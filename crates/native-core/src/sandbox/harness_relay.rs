//! Trusted single-request loopback front end. No provider credentials or general egress.
use super::*;
use std::net::{TcpListener, TcpStream};
use std::sync::Arc;

const MAX_HEADERS: usize = 16 * 1024;
const MAX_BODY: usize = 1024 * 1024;
const MAX_RESPONSE: usize = 1024 * 1024;

pub(super) struct FrontEnd {
    stop: Arc<AtomicBool>,
    thread: Option<std::thread::JoinHandle<io::Result<()>>>,
    pub port: u16,
}
impl Drop for FrontEnd {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release);
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}
fn invalid() -> io::Error {
    io::Error::new(
        io::ErrorKind::InvalidData,
        "invalid bounded harness relay request",
    )
}
fn parse_headers(bytes: &[u8], token: &str) -> io::Result<usize> {
    if bytes.len() > MAX_HEADERS || !bytes.is_ascii() || !bytes.ends_with(b"\r\n\r\n") {
        return Err(invalid());
    }
    let text = std::str::from_utf8(bytes).map_err(|_| invalid())?;
    let mut lines = text.split("\r\n");
    if lines.next() != Some("POST /v1/responses HTTP/1.1") {
        return Err(invalid());
    }
    let mut length = None;
    let mut authorized = false;
    let mut host = false;
    let mut count = 0;
    for line in lines {
        if line.is_empty() {
            continue;
        }
        count += 1;
        if count > 128 || line.starts_with([' ', '\t']) {
            return Err(invalid());
        }
        let (name, value) = line.split_once(':').ok_or_else(invalid)?;
        if name.is_empty()
            || !name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
            || value.bytes().any(|b| b < 32 && b != b'\t')
        {
            return Err(invalid());
        }
        let value = value.trim();
        match name.to_ascii_lowercase().as_str() {
            "content-length" => {
                if length.is_some()
                    || value.is_empty()
                    || !value.bytes().all(|b| b.is_ascii_digit())
                {
                    return Err(invalid());
                }
                let size = value.parse::<usize>().map_err(|_| invalid())?;
                if !(1..=MAX_BODY).contains(&size) {
                    return Err(invalid());
                }
                length = Some(size);
            }
            "authorization" => {
                if authorized {
                    return Err(invalid());
                }
                let expected = format!("Bearer {token}");
                if value.len() != expected.len()
                    || value
                        .bytes()
                        .zip(expected.bytes())
                        .fold(0u8, |acc, (a, b)| acc | (a ^ b))
                        != 0
                {
                    return Err(invalid());
                }
                authorized = true;
            }
            "host" => {
                if host || !value.starts_with("127.0.0.1:") {
                    return Err(invalid());
                }
                host = true;
            }
            "transfer-encoding" | "expect" | "upgrade" => return Err(invalid()),
            _ => {}
        }
    }
    if !authorized || !host {
        return Err(invalid());
    }
    length.ok_or_else(invalid)
}
fn read_some(
    stream: &mut impl Read,
    bytes: &mut [u8],
    stop: &AtomicBool,
    deadline: Instant,
) -> io::Result<usize> {
    loop {
        if stop.load(Ordering::Acquire) || Instant::now() >= deadline {
            return Err(io::Error::new(
                io::ErrorKind::TimedOut,
                "harness relay ended",
            ));
        }
        match stream.read(bytes) {
            Err(e)
                if matches!(
                    e.kind(),
                    io::ErrorKind::WouldBlock
                        | io::ErrorKind::TimedOut
                        | io::ErrorKind::Interrupted
                ) =>
            {
                continue;
            }
            result => return result,
        }
    }
}
fn forward(
    mut client: TcpStream,
    socket: &Path,
    token: &str,
    stop: &AtomicBool,
    deadline: Instant,
) -> io::Result<()> {
    client.set_read_timeout(Some(Duration::from_millis(100)))?;
    client.set_write_timeout(Some(Duration::from_millis(100)))?;
    let mut headers = Vec::new();
    let mut byte = [0];
    while !headers.ends_with(b"\r\n\r\n") {
        if headers.len() >= MAX_HEADERS {
            return Err(invalid());
        }
        if read_some(&mut client, &mut byte, stop, deadline)? == 0 {
            return Err(invalid());
        }
        headers.push(byte[0]);
    }
    let size = parse_headers(&headers, token)?;
    let mut body = vec![0; size];
    let mut offset = 0;
    while offset < size {
        let count = read_some(&mut client, &mut body[offset..], stop, deadline)?;
        if count == 0 {
            return Err(invalid());
        }
        offset += count;
    }
    let mut upstream = UnixStream::connect(socket)?;
    upstream.set_read_timeout(Some(Duration::from_millis(100)))?;
    upstream.set_write_timeout(Some(Duration::from_millis(100)))?;
    write!(
        upstream,
        "POST /v1/responses HTTP/1.1\r\nHost: agentstudio-relay\r\nAuthorization: Bearer {token}\r\nContent-Type: application/json\r\nContent-Length: {size}\r\nConnection: close\r\n\r\n"
    )?;
    upstream.write_all(&body)?;
    drop(body);
    let mut remaining = MAX_RESPONSE;
    let mut buffer = [0u8; 8192];
    loop {
        let count = read_some(&mut upstream, &mut buffer, stop, deadline)?;
        if count == 0 {
            return Ok(());
        }
        if count > remaining {
            return Err(invalid());
        }
        remaining -= count;
        client.write_all(&buffer[..count])?;
    }
}
#[cfg(test)]
fn start(socket: &Path, token: String, timeout: Duration) -> io::Result<FrontEnd> {
    start_at(socket, token, timeout, 0)
}
fn start_at(socket: &Path, token: String, timeout: Duration, port: u16) -> io::Result<FrontEnd> {
    if token.len() != 64
        || !token
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        || timeout.is_zero()
        || timeout > MAX_TIMEOUT
    {
        return Err(invalid());
    }
    let listener = TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, port))?;
    let port = listener.local_addr()?.port();
    listener.set_nonblocking(true)?;
    let stop = Arc::new(AtomicBool::new(false));
    let running = stop.clone();
    let socket = socket.to_path_buf();
    let thread = std::thread::spawn(move || {
        let deadline = Instant::now() + timeout;
        loop {
            if running.load(Ordering::Acquire) || Instant::now() >= deadline {
                return Ok(());
            }
            match listener.accept() {
                Ok((client, _)) => return forward(client, &socket, &token, &running, deadline),
                Err(e) if e.kind() == io::ErrorKind::WouldBlock => {
                    std::thread::sleep(Duration::from_millis(10))
                }
                Err(e) => return Err(e),
            }
        }
    });
    Ok(FrontEnd {
        stop,
        thread: Some(thread),
        port,
    })
}
pub(super) fn shim(exe: &str, args: &[String], input: Stdio) -> io::Result<()> {
    let token = std::env::var("OPENAI_API_KEY").map_err(|_| invalid())?;
    let model = std::env::var("AGENTSTUDIO_RELAY_MODEL").map_err(|_| invalid())?;
    let timeout = std::env::var("AGENTSTUDIO_RELAY_TIMEOUT_MS")
        .map_err(|_| invalid())?
        .parse::<u64>()
        .map_err(|_| invalid())?;
    if model.is_empty() || model.len() > 256 || model.contains('\0') || timeout > 60000 {
        return Err(invalid());
    }
    let front = start_at(
        Path::new("/relay/provider.sock"),
        token,
        Duration::from_millis(timeout),
        43117,
    )?;
    let home = Path::new("/tmp/home/.codex");
    use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
    fs::DirBuilder::new().mode(0o700).create(home)?;
    let mut config = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(home.join("config.toml"))?;
    let model = serde_json::to_string(&model).map_err(|_| invalid())?;
    write!(
        config,
        "model = {model}\nmodel_provider = \"agentstudio_relay\"\nweb_search = \"disabled\"\n[features]\nhooks = false\napi_key_model_discovery = false\ncode_mode_host = false\n[model_providers.agentstudio_relay]\nname = \"Agent Studio scoped relay\"\nbase_url = \"http://127.0.0.1:{}/v1\"\nwire_api = \"responses\"\nenv_key = \"OPENAI_API_KEY\"\nrequires_openai_auth = false\nsupports_websockets = false\nrequest_max_retries = 0\nstream_max_retries = 0\n",
        front.port
    )?;
    config.sync_all()?;
    drop(config);
    let mut child = Command::new(exe)
        .args(args)
        .env("TOKIO_WORKER_THREADS", "2")
        .env("RAYON_NUM_THREADS", "1")
        .stdin(input)
        .stdout(Stdio::inherit())
        .stderr(Stdio::inherit())
        .spawn()?;
    let status = child.wait()?;
    drop(front);
    // Preserve child terminal status without exposing proxy/request bodies through diagnostics.
    std::process::exit(status.code().unwrap_or(1));
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_smuggling_ambiguous_auth_and_nonresponses_routes() {
        let valid = "POST /v1/responses HTTP/1.1\r\nHost: 127.0.0.1:1\r\nAuthorization: Bearer synthetic\r\nContent-Length: 2\r\n\r\n";
        assert_eq!(parse_headers(valid.as_bytes(), "synthetic").unwrap(), 2);
        for altered in [
            valid.replace(
                "Content-Length: 2",
                "Content-Length: 2\r\nContent-Length: 2",
            ),
            valid.replace("Content-Length: 2", "Transfer-Encoding: chunked"),
            valid.replace("/v1/responses", "/v1/models"),
            valid.replace("Bearer synthetic", "Bearer wrong"),
            valid.replace("Content-Length: 2", "Content-Length: +2"),
            valid.replace("Content-Length: 2", "Content-Length: 1048577"),
            valid.replace("Host: ", " Host: "),
            valid.replace(
                "Content-Length: 2",
                "Content-Length: 2\r\nExpect: 100-continue",
            ),
        ] {
            assert!(parse_headers(altered.as_bytes(), "synthetic").is_err());
        }
    }

    #[test]
    fn forwards_one_bounded_request_to_uds_without_ambient_headers() {
        let mut random = [0; 16];
        getrandom::fill(&mut random).unwrap();
        let root =
            std::env::temp_dir().join(format!("studio-relay-{:032x}", u128::from_be_bytes(random)));
        fs::create_dir(&root).unwrap();
        let socket = root.join("provider.sock");
        let gateway = std::os::unix::net::UnixListener::bind(&socket).unwrap();
        let worker = std::thread::spawn(move || {
            let (mut connection, _) = gateway.accept().unwrap();
            connection
                .set_read_timeout(Some(Duration::from_secs(3)))
                .unwrap();
            let mut bytes = Vec::new();
            let mut byte = [0];
            while !bytes.ends_with(b"\r\n\r\n") {
                connection.read_exact(&mut byte).unwrap();
                bytes.push(byte[0]);
            }
            let header = String::from_utf8(bytes).unwrap();
            assert!(header.starts_with("POST /v1/responses HTTP/1.1\r\n"));
            assert!(!header.contains("Ambient"));
            assert!(header.contains("Connection: close"));
            let mut body = [0; 2];
            connection.read_exact(&mut body).unwrap();
            assert_eq!(&body, b"{}");
            connection
                .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nOK")
                .unwrap();
        });
        let token = "a".repeat(64);
        let front = start(&socket, token.clone(), Duration::from_secs(3)).unwrap();
        let mut client = TcpStream::connect((std::net::Ipv4Addr::LOCALHOST, front.port)).unwrap();
        client
            .set_read_timeout(Some(Duration::from_secs(3)))
            .unwrap();
        write!(client,"POST /v1/responses HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nAuthorization: Bearer {token}\r\nX-Ambient: must-not-forward\r\nContent-Length: 2\r\n\r\n{{}}",front.port).unwrap();
        let mut response = String::new();
        client.read_to_string(&mut response).unwrap();
        assert!(response.ends_with("\r\n\r\nOK"));
        worker.join().unwrap();
        drop(front);
        fs::remove_dir_all(root).unwrap();
    }
}
