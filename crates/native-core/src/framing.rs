//! Length-prefixed JSON framing (ADR 0003 §1, §3), mirroring `packages/contracts/src/framing.ts`.
//!
//! Frame = uint32 big-endian body length + UTF-8 JSON body. The size cap is checked on the header
//! BEFORE any body byte is buffered or read. Any framing error poisons the decoder: the caller
//! must close the transport (no resynchronisation).

use std::fmt;
use std::io::{self, Read};

use serde::Serialize;
use serde_json::Value;

/// Max frame body size in bytes (`MAX_FRAME_BYTES` in protocol.ts).
pub const MAX_FRAME_BYTES: usize = 64 * 1024;
/// Frame header size (`FRAME_HEADER_BYTES` in protocol.ts).
pub const FRAME_HEADER_BYTES: usize = 4;

/// Mirrors TS `FrameErrorReason`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FrameErrorReason {
    Oversize,
    InvalidUtf8,
    InvalidJson,
}

impl FrameErrorReason {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Oversize => "OVERSIZE",
            Self::InvalidUtf8 => "INVALID_UTF8",
            Self::InvalidJson => "INVALID_JSON",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FrameError {
    pub reason: FrameErrorReason,
    pub message: String,
}

impl FrameError {
    fn new(reason: FrameErrorReason, message: impl Into<String>) -> Self {
        Self {
            reason,
            message: message.into(),
        }
    }
}

impl fmt::Display for FrameError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}: {}", self.reason.as_str(), self.message)
    }
}

impl std::error::Error for FrameError {}

/// Encode one value as a length-prefixed frame. Fails with `Oversize` if the body exceeds `max_bytes`.
pub fn encode_frame<T: Serialize + ?Sized>(
    value: &T,
    max_bytes: usize,
) -> Result<Vec<u8>, FrameError> {
    let body = serde_json::to_vec(value).map_err(|e| {
        FrameError::new(
            FrameErrorReason::InvalidJson,
            format!("cannot serialize frame: {e}"),
        )
    })?;
    let len = u32::try_from(body.len())
        .ok()
        .filter(|&l| (l as usize) <= max_bytes)
        .ok_or_else(|| {
            FrameError::new(
                FrameErrorReason::Oversize,
                format!("frame {} > {max_bytes}", body.len()),
            )
        })?;
    let mut out = Vec::with_capacity(FRAME_HEADER_BYTES + body.len());
    out.extend_from_slice(&len.to_be_bytes());
    out.extend_from_slice(&body);
    Ok(out)
}

/// Decode a complete frame body: strict UTF-8, then JSON.
pub fn decode_body(body: &[u8]) -> Result<Value, FrameError> {
    let text = std::str::from_utf8(body).map_err(|_| {
        FrameError::new(
            FrameErrorReason::InvalidUtf8,
            "frame body is not valid UTF-8",
        )
    })?;
    serde_json::from_str(text).map_err(|_| {
        FrameError::new(
            FrameErrorReason::InvalidJson,
            "frame body is not valid JSON",
        )
    })
}

fn check_len(header: [u8; FRAME_HEADER_BYTES], max_bytes: usize) -> Result<usize, FrameError> {
    let len = u32::from_be_bytes(header);
    // usize is at least 32 bits on every supported target; fall back to Oversize otherwise.
    match usize::try_from(len) {
        Ok(l) if l <= max_bytes => Ok(l),
        _ => Err(FrameError::new(
            FrameErrorReason::Oversize,
            format!("announced frame {len} > {max_bytes}"),
        )),
    }
}

/// Incremental decoder, mirroring TS `FrameDecoder`.
#[derive(Debug)]
pub struct FrameDecoder {
    buf: Vec<u8>,
    poisoned: Option<FrameErrorReason>,
    max_bytes: usize,
}

impl Default for FrameDecoder {
    fn default() -> Self {
        Self::new(MAX_FRAME_BYTES)
    }
}

impl FrameDecoder {
    pub fn new(max_bytes: usize) -> Self {
        Self {
            buf: Vec::new(),
            poisoned: None,
            max_bytes,
        }
    }

    /// Append a chunk and return every complete frame. After any error the decoder is poisoned and
    /// every later call fails with the ORIGINAL reason.
    pub fn push(&mut self, chunk: &[u8]) -> Result<Vec<Value>, FrameError> {
        if let Some(reason) = self.poisoned {
            return Err(FrameError::new(
                reason,
                "decoder poisoned after previous error; close the transport",
            ));
        }
        self.buf.extend_from_slice(chunk);
        let mut out = Vec::new();
        while let Some(header) = self.buf.first_chunk::<FRAME_HEADER_BYTES>() {
            let len = match check_len(*header, self.max_bytes) {
                Ok(l) => l,
                Err(e) => return Err(self.poison(e)),
            };
            if self.buf.len() < FRAME_HEADER_BYTES + len {
                break;
            }
            let decoded = decode_body(&self.buf[FRAME_HEADER_BYTES..FRAME_HEADER_BYTES + len]);
            self.buf.drain(..FRAME_HEADER_BYTES + len);
            match decoded {
                Ok(v) => out.push(v),
                Err(e) => return Err(self.poison(e)),
            }
        }
        Ok(out)
    }

    fn poison(&mut self, e: FrameError) -> FrameError {
        self.poisoned = Some(e.reason);
        e
    }

    /// Bytes buffered but not yet forming a complete frame.
    pub fn pending(&self) -> usize {
        self.buf.len()
    }

    pub fn poisoned(&self) -> Option<FrameErrorReason> {
        self.poisoned
    }
}

/// Error from the blocking reader.
#[derive(Debug)]
pub enum ReadFrameError {
    Frame(FrameError),
    /// The peer closed the transport in the middle of a header or body.
    Truncated,
    Io(io::Error),
}

impl fmt::Display for ReadFrameError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Frame(e) => write!(f, "{e}"),
            Self::Truncated => write!(f, "transport closed inside a frame"),
            Self::Io(e) => write!(f, "transport read error: {e}"),
        }
    }
}

impl std::error::Error for ReadFrameError {}

/// Blocking read of one frame. Reads exactly the 4-byte header, checks the cap, and only then
/// reads exactly `len` body bytes; an oversize header is rejected without consuming any body byte.
/// Returns `Ok(None)` on a clean EOF at a frame boundary.
pub fn read_frame<R: Read>(
    reader: &mut R,
    max_bytes: usize,
) -> Result<Option<Value>, ReadFrameError> {
    let mut header = [0u8; FRAME_HEADER_BYTES];
    let mut got = 0;
    while got < FRAME_HEADER_BYTES {
        match reader.read(&mut header[got..]) {
            Ok(0) if got == 0 => return Ok(None),
            Ok(0) => return Err(ReadFrameError::Truncated),
            Ok(n) => got += n,
            Err(e) if e.kind() == io::ErrorKind::Interrupted => {}
            Err(e) => return Err(ReadFrameError::Io(e)),
        }
    }
    let len = check_len(header, max_bytes).map_err(ReadFrameError::Frame)?;
    let mut body = vec![0u8; len];
    reader.read_exact(&mut body).map_err(|e| match e.kind() {
        io::ErrorKind::UnexpectedEof => ReadFrameError::Truncated,
        _ => ReadFrameError::Io(e),
    })?;
    decode_body(&body).map(Some).map_err(ReadFrameError::Frame)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrip_and_split_chunks() {
        let f = encode_frame(&serde_json::json!({"a": 1}), MAX_FRAME_BYTES).unwrap();
        let mut d = FrameDecoder::default();
        let mut out = Vec::new();
        for b in &f {
            out.extend(d.push(std::slice::from_ref(b)).unwrap());
        }
        assert_eq!(out, vec![serde_json::json!({"a": 1})]);
        assert_eq!(d.pending(), 0);
    }

    #[test]
    fn poison_keeps_original_reason() {
        let mut d = FrameDecoder::new(4);
        assert_eq!(
            d.push(&[0, 0, 0, 5]).unwrap_err().reason,
            FrameErrorReason::Oversize
        );
        // A valid frame afterwards still fails, with the original reason.
        assert_eq!(
            d.push(&[0, 0, 0, 1, b'1']).unwrap_err().reason,
            FrameErrorReason::Oversize
        );

        let mut d = FrameDecoder::default();
        assert_eq!(
            d.push(&[0, 0, 0, 1, 0xff]).unwrap_err().reason,
            FrameErrorReason::InvalidUtf8
        );
        assert_eq!(
            d.push(&[0, 0, 0, 5]).unwrap_err().reason,
            FrameErrorReason::InvalidUtf8
        );
    }

    #[test]
    fn encode_rejects_oversize() {
        let big = "x".repeat(MAX_FRAME_BYTES);
        assert_eq!(
            encode_frame(&big, MAX_FRAME_BYTES).unwrap_err().reason,
            FrameErrorReason::Oversize
        );
    }

    #[test]
    fn read_frame_does_not_consume_oversize_body() {
        let mut data: &[u8] = &[0, 1, 0, 1, b'{', b'}'];
        match read_frame(&mut data, MAX_FRAME_BYTES) {
            Err(ReadFrameError::Frame(e)) => assert_eq!(e.reason, FrameErrorReason::Oversize),
            other => panic!("unexpected {other:?}"),
        }
        assert_eq!(data, b"{}", "body bytes must remain unread");
    }

    #[test]
    fn read_frame_eof_and_truncation() {
        let mut empty: &[u8] = &[];
        assert!(matches!(read_frame(&mut empty, MAX_FRAME_BYTES), Ok(None)));
        let mut partial: &[u8] = &[0, 0];
        assert!(matches!(
            read_frame(&mut partial, MAX_FRAME_BYTES),
            Err(ReadFrameError::Truncated)
        ));
        let mut partial_body: &[u8] = &[0, 0, 0, 3, b'['];
        assert!(matches!(
            read_frame(&mut partial_body, MAX_FRAME_BYTES),
            Err(ReadFrameError::Truncated)
        ));
    }
}
