//! Immutable content-addressed revisions and the trusted, handle-based patch gateway.
use crate::protocol::{ErrorCode, RpcError};
use crate::workspace::WorkspaceSnapshot;
use rustix::fd::{AsFd, OwnedFd};
use rustix::fs::{
    AtFlags, Dir, FileType, Mode, OFlags, RenameFlags, ResolveFlags, fchmod, fstat, fsync, mkdirat,
    openat2, renameat_with, unlinkat,
};
use rustix::io::Errno;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};
use std::fs::File;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
mod testing;
mod transaction;
pub use testing::{TestOutcome, TestResult};
pub use transaction::{PendingTransaction, TransactionStatus};
const FILE_LIMIT: usize = 16 * 1024;
const TOTAL_LIMIT: usize = 256 * 1024;
const BENEATH: ResolveFlags = ResolveFlags::BENEATH
    .union(ResolveFlags::NO_SYMLINKS)
    .union(ResolveFlags::NO_MAGICLINKS)
    .union(ResolveFlags::NO_XDEV);
fn invalid() -> RpcError {
    RpcError::new(
        ErrorCode::InvalidMessage,
        "unsupported or invalid patch content, path or scope",
    )
}
fn conflict() -> RpcError {
    RpcError::new(
        ErrorCode::Conflict,
        "patch state changed or recovery is required; preserve source and backups",
    )
}
fn stale() -> RpcError {
    RpcError::new(ErrorCode::StaleBase, "patch base or target bytes changed")
}
fn io_error(_: impl std::fmt::Debug) -> RpcError {
    RpcError::new(
        ErrorCode::UnsupportedIsolation,
        "secure patch storage or filesystem operation unavailable",
    )
}
pub fn hash(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}
fn hex(s: &str, n: usize) -> bool {
    s.len() == n
        && s.bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}
fn uuid(s: &str) -> bool {
    s.len() == 36
        && s.bytes().enumerate().all(|(i, b)| match i {
            8 | 13 | 18 | 23 => b == b'-',
            14 => (b'1'..=b'8').contains(&b),
            19 => matches!(b, b'8' | b'9' | b'a' | b'b'),
            _ => b.is_ascii_digit() || (b'a'..=b'f').contains(&b),
        })
}
pub fn validate_path(path: &str) -> Result<(), RpcError> {
    if path.len() > 512 || path.is_empty() || !path.is_ascii() || path.split('/').count() > 32 {
        return Err(invalid());
    }
    for part in path.split('/') {
        let lower = part.to_ascii_lowercase();
        let stem = lower.split('.').next().unwrap_or("");
        if part.is_empty()
            || matches!(part, "." | "..")
            || part.ends_with(['.', ' '])
            || part
                .chars()
                .any(|c| c.is_control() || "\\:*?<>|\"".contains(c))
            || lower == ".git"
            || lower.starts_with(".agentstudio-")
            || lower == ".env"
            || lower.starts_with(".env.")
            || [
                ".ssh",
                ".aws",
                ".gnupg",
                ".netrc",
                ".npmrc",
                ".pypirc",
                ".git-credentials",
                "credentials.json",
                "id_rsa",
                "id_ed25519",
            ]
            .contains(&lower.as_str())
            || [".pem", ".p12", ".pfx", ".key"]
                .iter()
                .any(|s| lower.ends_with(s))
            || [
                "con", "prn", "aux", "nul", "com1", "com2", "com3", "com4", "com5", "com6", "com7",
                "com8", "com9", "lpt1", "lpt2", "lpt3", "lpt4", "lpt5", "lpt6", "lpt7", "lpt8",
                "lpt9",
            ]
            .contains(&stem)
        {
            return Err(invalid());
        }
    }
    Ok(())
}
fn text(bytes: &[u8]) -> Result<(), RpcError> {
    let value = std::str::from_utf8(bytes).map_err(|_| invalid())?;
    if bytes.len() > FILE_LIMIT
        || value
            .chars()
            .any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t'))
        || value
            .lines()
            .any(|l| l.starts_with("-----BEGIN ") && l.contains("PRIVATE KEY-----"))
    {
        return Err(invalid());
    }
    Ok(())
}
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PatchFile {
    pub path: String,
    pub before_hash: Option<String>,
    pub after_hash: Option<String>,
    pub before_executable: Option<bool>,
    pub after_executable: Option<bool>,
    pub before_mode: Option<u32>,
    pub after_mode: Option<u32>,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PatchRevision {
    pub id: String,
    pub patch_id: String,
    pub session_id: String,
    pub revision: u64,
    pub workspace_id: String,
    pub base_commit: String,
    pub base_manifest_hash: String,
    pub files: Vec<PatchFile>,
    pub scope: Vec<String>,
    pub required_tests: Vec<String>,
}
impl PatchRevision {
    pub fn digest(&self) -> Result<String, RpcError> {
        if !uuid(&self.id)
            || !uuid(&self.patch_id)
            || !uuid(&self.session_id)
            || self.revision == 0
            || self.revision > 128
            || self.workspace_id.is_empty()
            || self.workspace_id.len() > 256
            || !hex(&self.base_commit, 40)
            || !hex(&self.base_manifest_hash, 64)
            || self.files.is_empty()
            || self.files.len() > 64
            || self.scope.len() > 64
            || self.required_tests.len() > 32
            || self.required_tests.iter().any(|v| !uuid(v))
            || self.required_tests.iter().collect::<BTreeSet<_>>().len()
                != self.required_tests.len()
        {
            return Err(invalid());
        }
        let mut scope = BTreeSet::new();
        for p in &self.scope {
            validate_path(p)?;
            if !scope.insert(p.to_ascii_lowercase()) {
                return Err(invalid());
            }
        }
        let mut paths = BTreeSet::new();
        let mut previous = "";
        for f in &self.files {
            validate_path(&f.path)?;
            if f.path.as_str() <= previous
                || !paths.insert(f.path.to_ascii_lowercase())
                || !self.scope.contains(&f.path)
                || f.before_hash.is_none() != f.before_executable.is_none()
                || f.after_hash.is_none() != f.after_executable.is_none()
                || f.before_hash.is_none() != f.before_mode.is_none()
                || f.after_hash.is_none() != f.after_mode.is_none()
                || f.before_mode
                    .iter()
                    .chain(f.after_mode.iter())
                    .any(|m| m & !0o777 != 0)
                || f.before_mode.map(|m| m & 0o100 != 0) != f.before_executable
                || f.after_mode.map(|m| m & 0o100 != 0) != f.after_executable
                || f.before_hash.is_some()
                    && f.after_hash.is_some()
                    && f.before_mode != f.after_mode
                || f.before_hash
                    .iter()
                    .chain(f.after_hash.iter())
                    .any(|v| !hex(v, 64))
                || f.before_hash == f.after_hash && f.before_executable == f.after_executable
                || f.before_hash.is_some()
                    && f.after_hash.is_some()
                    && f.before_executable != f.after_executable
            {
                return Err(invalid());
            }
            previous = &f.path;
        }
        if paths.iter().any(|path| {
            path.match_indices('/')
                .any(|(end, _)| paths.contains(&path[..end]))
        }) {
            return Err(RpcError::new(
                ErrorCode::PolicyDenied,
                "one patch cannot replace a file with a folder of the same name; use two separate changes",
            ));
        }
        let value = serde_json::to_value(self).map_err(io_error)?;
        let bytes = serde_json::to_vec(&value).map_err(io_error)?;
        if bytes.len() > 48 * 1024 {
            return Err(invalid());
        }
        Ok(hash(&bytes))
    }
}
#[derive(Clone)]
struct Content {
    bytes: Vec<u8>,
    executable: bool,
    permissions: u32,
}
fn open_dir(root: impl AsFd, path: impl AsRef<Path>) -> Result<OwnedFd, RpcError> {
    openat2(
        root,
        path.as_ref(),
        OFlags::RDONLY | OFlags::DIRECTORY | OFlags::CLOEXEC,
        Mode::empty(),
        BENEATH,
    )
    .map_err(io_error)
}
/// Open the parent of `path` without creating anything; `None` means a folder on the way is absent.
/// Every component is checked for case aliases and opened without following symlinks.
fn existing_parent(root: &OwnedFd, path: &str) -> Result<Option<OwnedFd>, RpcError> {
    walk_parents(root, path, None)
}
// Parent folders are implied by approved file paths. Scratch creation is private;
// original creation is called only inside the receipt-authorized apply path.
// Empty folders are retained on rollback; no directory or unrelated content is deleted.
fn ensure_parent_dirs(root: &OwnedFd, path: &str, mode: u32) -> Result<OwnedFd, RpcError> {
    walk_parents(root, path, Some(mode))?.ok_or_else(invalid)
}
fn walk_parents(
    root: &OwnedFd,
    path: &str,
    create: Option<u32>,
) -> Result<Option<OwnedFd>, RpcError> {
    validate_path(path)?;
    let parts: Vec<&str> = path.split('/').collect();
    let mut current = open_dir(root, Path::new("."))?;
    for component in &parts[..parts.len() - 1] {
        let mut present = false;
        for (count, entry) in Dir::read_from(&current).map_err(io_error)?.enumerate() {
            let entry = entry.map_err(io_error)?;
            let name = entry.file_name().to_str().map_err(|_| invalid())?;
            if count >= 16384 || name != *component && name.eq_ignore_ascii_case(component) {
                return Err(invalid());
            }
            present |= name == *component;
        }
        let mut created = None;
        if !present {
            let Some(mode) = create else {
                return Ok(None);
            };
            match mkdirat(&current, *component, Mode::RUSR | Mode::WUSR | Mode::XUSR) {
                Ok(()) => created = Some(mode),
                Err(Errno::EXIST) => (),
                Err(error) => return Err(io_error(error)),
            }
        }
        let next = open_dir(&current, Path::new(component))?;
        if let Some(mode) = created {
            fchmod(&next, Mode::from_raw_mode(mode)).map_err(io_error)?;
            fsync(&current).map_err(io_error)?;
        }
        current = next;
    }
    Ok(Some(current))
}
fn read_file(root: impl AsFd, path: &Path, limit: usize) -> Result<Option<Content>, RpcError> {
    let fd = match openat2(
        root,
        path,
        OFlags::RDONLY | OFlags::NONBLOCK | OFlags::CLOEXEC,
        Mode::empty(),
        BENEATH,
    ) {
        Ok(fd) => fd,
        Err(Errno::NOENT) => return Ok(None),
        Err(e) => return Err(io_error(e)),
    };
    let before = fstat(&fd).map_err(io_error)?;
    if !FileType::from_raw_mode(before.st_mode).is_file()
        || before.st_nlink != 1
        || before.st_size < 0
        || before.st_size as usize > limit
    {
        return Err(invalid());
    }
    let mut file = File::from(fd);
    let mut bytes = Vec::new();
    Read::by_ref(&mut file)
        .take(limit as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(io_error)?;
    let after = fstat(&file).map_err(io_error)?;
    if bytes.len() > limit
        || before.st_ino != after.st_ino
        || before.st_dev != after.st_dev
        || before.st_size != after.st_size
        || before.st_mtime != after.st_mtime
        || before.st_mtime_nsec != after.st_mtime_nsec
        || before.st_ctime != after.st_ctime
        || before.st_ctime_nsec != after.st_ctime_nsec
    {
        return Err(stale());
    }
    Ok(Some(Content {
        bytes,
        executable: before.st_mode & 0o100 != 0,
        permissions: before.st_mode & 0o7777,
    }))
}
fn create_file(
    root: impl AsFd,
    path: &Path,
    bytes: &[u8],
    permissions: u32,
) -> Result<(), RpcError> {
    let fd = openat2(
        &root,
        path,
        OFlags::RDWR | OFlags::CREATE | OFlags::EXCL | OFlags::CLOEXEC,
        Mode::RUSR | Mode::WUSR,
        BENEATH,
    )
    .map_err(io_error)?;
    let mut file = File::from(fd);
    let written = file
        .write_all(bytes)
        .and_then(|()| Ok(fchmod(&file, Mode::from_raw_mode(permissions))?))
        .and_then(|()| file.sync_all());
    if let Err(error) = written {
        // This call created the file exclusively; do not leave a partial one (for example, disk full).
        let _ = unlinkat(&root, path, AtFlags::empty());
        return Err(io_error(error));
    }
    fsync(root).map_err(io_error)
}
/// Private store records become visible under their final name only when complete, even after a crash.
fn create_record(store: &OwnedFd, name: &str, bytes: &[u8]) -> Result<(), RpcError> {
    let temporary = format!(".tmp-{name}");
    match unlinkat(store, temporary.as_str(), AtFlags::empty()) {
        Ok(()) | Err(Errno::NOENT) => (),
        Err(error) => return Err(io_error(error)),
    }
    create_file(store, Path::new(&temporary), bytes, 0o600)?;
    renameat_with(
        store,
        temporary.as_str(),
        store,
        name,
        RenameFlags::NOREPLACE,
    )
    .map_err(io_error)?;
    fsync(store).map_err(io_error)
}
fn scan(root: &OwnedFd) -> Result<BTreeMap<String, Content>, RpcError> {
    fn walk(
        root: &OwnedFd,
        dir: &OwnedFd,
        prefix: &str,
        out: &mut BTreeMap<String, Content>,
        total: &mut usize,
        seen: &mut BTreeSet<String>,
    ) -> Result<(), RpcError> {
        if prefix.split('/').count() > 32 {
            return Err(invalid());
        }
        for e in Dir::read_from(dir).map_err(io_error)? {
            let e = e.map_err(io_error)?;
            let name = e.file_name().to_str().map_err(|_| invalid())?;
            if [".", ".."].contains(&name) {
                continue;
            }
            let path = if prefix.is_empty() {
                name.to_owned()
            } else {
                format!("{prefix}/{name}")
            };
            validate_path(&path)?;
            if seen.len() >= 16384 || !seen.insert(path.to_ascii_lowercase()) {
                return Err(invalid());
            }
            match e.file_type() {
                FileType::Directory => {
                    let child = open_dir(root, &path)?;
                    walk(root, &child, &path, out, total, seen)?;
                }
                FileType::RegularFile => {
                    let content =
                        read_file(root, Path::new(&path), 16 * 1024 * 1024)?.ok_or_else(stale)?;
                    *total += content.bytes.len();
                    if *total > 64 * 1024 * 1024 {
                        return Err(invalid());
                    }
                    if out.keys().any(|p| p.eq_ignore_ascii_case(&path)) {
                        return Err(invalid());
                    }
                    out.insert(path, content);
                }
                _ => return Err(invalid()),
            }
        }
        Ok(())
    }
    let mut out = BTreeMap::new();
    walk(root, root, "", &mut out, &mut 0, &mut BTreeSet::new())?;
    Ok(out)
}
pub struct PatchStore {
    fd: OwnedFd,
    original: PathBuf,
    workspace_id: String,
}
impl PatchStore {
    pub fn open(parent: &Path, original: &Path, workspace_id: &str) -> Result<Self, RpcError> {
        let parent = crate::workspace::open_root(parent).map_err(io_error)?;
        let info = fstat(&parent).map_err(io_error)?;
        if info.st_uid != rustix::process::geteuid().as_raw() || info.st_mode & 0o077 != 0 {
            return Err(invalid());
        }
        let name = format!("agent-studio-patches-{}", hash(workspace_id.as_bytes()));
        match mkdirat(&parent, name.as_str(), Mode::RUSR | Mode::WUSR | Mode::XUSR) {
            Ok(()) => fsync(&parent).map_err(io_error)?,
            Err(Errno::EXIST) => (),
            Err(e) => return Err(io_error(e)),
        }
        let fd = open_dir(&parent, &name)?;
        let info = fstat(&fd).map_err(io_error)?;
        if info.st_uid != rustix::process::geteuid().as_raw() || info.st_mode & 0o077 != 0 {
            return Err(invalid());
        }
        Ok(Self {
            fd,
            original: original.to_owned(),
            workspace_id: workspace_id.into(),
        })
    }
    fn put_blob(&self, content: &Content) -> Result<String, RpcError> {
        text(&content.bytes)?;
        let digest = hash(&content.bytes);
        let name = format!("blob-{digest}");
        if let Some(old) = read_file(&self.fd, Path::new(&name), FILE_LIMIT)? {
            if old.bytes != content.bytes {
                return Err(conflict());
            }
            return Ok(digest);
        }
        // The private directory has a hard total quota; no implicit deletion of review evidence.
        let mut size = 0u64;
        let mut count = 0;
        for e in Dir::read_from(&self.fd).map_err(io_error)? {
            let e = e.map_err(io_error)?;
            let n = e.file_name().to_str().map_err(|_| invalid())?;
            if n.starts_with("blob-") {
                count += 1;
                size += read_file(&self.fd, Path::new(n), FILE_LIMIT)?
                    .ok_or_else(conflict)?
                    .bytes
                    .len() as u64;
            }
        }
        if count >= 2048 || size + content.bytes.len() as u64 > 16 * 1024 * 1024 {
            return Err(RpcError::new(
                ErrorCode::BudgetExceeded,
                "patch artifact quota reached",
            ));
        }
        create_file(&self.fd, Path::new(&name), &content.bytes, 0o600)?;
        Ok(digest)
    }
    fn blob(&self, digest: &str) -> Result<Vec<u8>, RpcError> {
        if !hex(digest, 64) {
            return Err(invalid());
        }
        let content = read_file(&self.fd, Path::new(&format!("blob-{digest}")), FILE_LIMIT)?
            .ok_or_else(conflict)?;
        if hash(&content.bytes) != digest {
            return Err(conflict());
        }
        text(&content.bytes)?;
        Ok(content.bytes)
    }
    pub fn revision(&self, id: &str) -> Result<PatchRevision, RpcError> {
        if !uuid(id) {
            return Err(invalid());
        }
        let bytes = read_file(
            &self.fd,
            Path::new(&format!("revision-{id}.json")),
            64 * 1024,
        )?
        .ok_or_else(conflict)?
        .bytes;
        let revision: PatchRevision = serde_json::from_slice(&bytes).map_err(io_error)?;
        revision.digest()?;
        if revision.workspace_id != self.workspace_id || revision.id != id {
            return Err(conflict());
        }
        Ok(revision)
    }
    pub fn revisions(&self) -> Result<Vec<PatchRevision>, RpcError> {
        let mut out = Vec::new();
        for e in Dir::read_from(&self.fd).map_err(io_error)? {
            let e = e.map_err(io_error)?;
            let n = e.file_name().to_str().map_err(|_| invalid())?;
            if let Some(id) = n
                .strip_prefix("revision-")
                .and_then(|s| s.strip_suffix(".json"))
            {
                if out.len() >= 128 {
                    return Err(invalid());
                }
                out.push(self.revision(id)?);
            }
        }
        out.sort_by(|a, b| {
            a.patch_id
                .cmp(&b.patch_id)
                .then(a.revision.cmp(&b.revision))
        });
        Ok(out)
    }
    pub fn latest(&self, revision: &PatchRevision) -> Result<(), RpcError> {
        if self
            .revisions()?
            .iter()
            .any(|r| r.patch_id == revision.patch_id && r.revision > revision.revision)
        {
            return Err(stale());
        }
        Ok(())
    }
    pub fn capture(
        &self,
        snapshot: &WorkspaceSnapshot,
        id: &str,
        patch_id: &str,
        session_id: &str,
        scope: Vec<String>,
        required_tests: Vec<String>,
    ) -> Result<PatchRevision, RpcError> {
        if snapshot.original_root() != self.original {
            return Err(stale());
        }
        if self.pending()?.is_some() {
            return Err(conflict());
        }
        let existing = self.revisions()?;
        if existing.len() >= 128 {
            return Err(RpcError::new(
                ErrorCode::BudgetExceeded,
                "patch revision quota reached",
            ));
        }
        let previous = existing
            .iter()
            .filter(|r| r.patch_id == patch_id)
            .max_by_key(|r| r.revision);
        if previous.is_some_and(|r| {
            r.session_id != session_id
                || r.base_commit != snapshot.base_commit()
                || r.base_manifest_hash != snapshot.manifest_digest()
                || r.required_tests.len() > required_tests.len()
        }) {
            return Err(stale());
        }
        snapshot.verify_original_unchanged().map_err(|_| stale())?;
        let original = crate::workspace::open_root(&self.original).map_err(io_error)?;
        let mut before = BTreeMap::new();
        for path in snapshot.tracked_paths() {
            before.insert(
                path.clone(),
                read_file(&original, Path::new(path), 16 * 1024 * 1024)?.ok_or_else(stale)?,
            );
        }
        let after = scan(&crate::workspace::open_root(snapshot.root()).map_err(io_error)?)?;
        let keys: BTreeSet<_> = before.keys().chain(after.keys()).collect();
        let mut files = Vec::new();
        let mut total = 0;
        for path in keys {
            let a = before.get(path);
            let b = after.get(path);
            if a.map(|c| (&c.bytes, c.executable)) == b.map(|c| (&c.bytes, c.executable)) {
                continue;
            }
            if a.is_some_and(|c| c.permissions & !0o777 != 0) {
                return Err(invalid());
            }
            if !scope.contains(path) {
                return Err(RpcError::new(
                    ErrorCode::PolicyDenied,
                    "scratch diff exceeds the approved write scope",
                ));
            }
            for c in a.into_iter().chain(b) {
                total += c.bytes.len();
            }
            if total > TOTAL_LIMIT {
                return Err(invalid());
            }
            files.push(PatchFile {
                path: path.clone(),
                before_hash: a.map(|c| self.put_blob(c)).transpose()?,
                after_hash: b.map(|c| self.put_blob(c)).transpose()?,
                before_executable: a.map(|c| c.executable),
                after_executable: b.map(|c| c.executable),
                before_mode: a.map(|c| c.permissions),
                after_mode: b.map(|_| a.map(|c| c.permissions).unwrap_or(0o644)),
            });
        }
        let number = previous.map(|r| r.revision).unwrap_or(0) + 1;
        let revision = PatchRevision {
            id: id.into(),
            patch_id: patch_id.into(),
            session_id: session_id.into(),
            workspace_id: self.workspace_id.clone(),
            revision: number,
            base_commit: snapshot.base_commit().into(),
            base_manifest_hash: snapshot.manifest_digest().into(),
            files,
            scope,
            required_tests,
        };
        revision.digest()?;
        create_record(
            &self.fd,
            &format!("revision-{id}.json"),
            &serde_json::to_vec(&revision).map_err(io_error)?,
        )?;
        Ok(revision)
    }
    pub fn base_content(snapshot: &WorkspaceSnapshot, path: &str) -> Result<String, RpcError> {
        validate_path(path)?;
        if !snapshot.tracked_paths().contains(&path.to_owned()) {
            return Ok(String::new());
        }
        let root = crate::workspace::open_root(snapshot.original_root()).map_err(io_error)?;
        let data = read_file(&root, Path::new(path), FILE_LIMIT)?.ok_or_else(stale)?;
        text(&data.bytes)?;
        snapshot.verify_original_unchanged().map_err(|_| stale())?;
        String::from_utf8(data.bytes).map_err(io_error)
    }
    pub fn content(&self, revision_id: &str, path: &str, side: &str) -> Result<String, RpcError> {
        let r = self.revision(revision_id)?;
        let f = r
            .files
            .iter()
            .find(|f| f.path == path)
            .ok_or_else(invalid)?;
        let digest = match side {
            "old" => &f.before_hash,
            "new" => &f.after_hash,
            _ => return Err(invalid()),
        };
        String::from_utf8(
            digest
                .as_ref()
                .map(|d| self.blob(d))
                .transpose()?
                .unwrap_or_default(),
        )
        .map_err(io_error)
    }
    pub fn edit_scratch(
        snapshot: &WorkspaceSnapshot,
        path: &str,
        value: Option<&str>,
    ) -> Result<(), RpcError> {
        validate_path(path)?;
        if let Some(v) = value {
            text(v.as_bytes())?;
        }
        let root = crate::workspace::open_root(snapshot.root()).map_err(io_error)?;
        let p = Path::new(path);
        let parent = match value {
            Some(_) => ensure_parent_dirs(&root, path, 0o700)?,
            None => existing_parent(&root, path)?.ok_or_else(invalid)?,
        };
        let leaf = p.file_name().ok_or_else(invalid)?;
        // Scratch only: replacing an ordinary file never follows a leaf symlink.
        let old = read_file(&parent, Path::new(leaf), 16 * 1024 * 1024)?;
        // Unchanged opaque assets can exist beside source, but cannot be replaced
        // or deleted through a text-edit operation (including value=None).
        if let Some(content) = &old {
            text(&content.bytes)?;
        }
        let executable = old.as_ref().is_some_and(|c| c.executable);
        if old.is_some() {
            unlinkat(&parent, leaf, AtFlags::empty()).map_err(io_error)?;
        }
        if let Some(value) = value {
            create_file(
                &parent,
                Path::new(leaf),
                value.as_bytes(),
                if executable { 0o755 } else { 0o644 },
            )?;
        }
        fsync(&parent).map_err(io_error)
    }
}
