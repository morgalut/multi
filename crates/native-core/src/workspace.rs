//! Linux snapshot boundary. Git sees only disposable, broker-built metadata and copied source.
use rustix::fd::{AsFd, OwnedFd};
use rustix::fs::{
    AtFlags, CWD, Dir, FileType, Mode, OFlags, ResolveFlags, Stat, fchmod, fstat, fstatfs, mkdirat,
    open, openat2, unlinkat,
};
use rustix::io::Errno;
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};
use std::fmt;
use std::fs::File;
use std::io::{Read, Seek, Write};
use std::os::unix::ffi::OsStrExt;
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

mod harness_context;
pub use harness_context::{ScopedContext, ScopedContextFile};

const MAX_FILES: usize = 16_384;
const MAX_FILE_BYTES: u64 = 16 * 1024 * 1024;
const MAX_SOURCE_BYTES: u64 = 64 * 1024 * 1024;
const MAX_GIT_BYTES: u64 = 256 * 1024 * 1024;
const MAX_GIT_ENTRIES: usize = 65_536;
const MAX_GIT_OUTPUT: u64 = 8 * 1024 * 1024;
const MAX_DEPTH: usize = 128;
const GIT: &str = "/usr/bin/git";
const BENEATH: ResolveFlags = ResolveFlags::BENEATH
    .union(ResolveFlags::NO_SYMLINKS)
    .union(ResolveFlags::NO_MAGICLINKS);
const PRIVATE: Mode = Mode::RUSR.union(Mode::WUSR).union(Mode::XUSR);
const FILE_MODE: Mode = Mode::RUSR.union(Mode::WUSR);

#[derive(Debug)]
pub struct WorkspaceError {
    pub code: &'static str,
    pub message: &'static str,
}

impl fmt::Display for WorkspaceError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}

impl std::error::Error for WorkspaceError {}

fn unsupported(message: &'static str) -> WorkspaceError {
    WorkspaceError {
        code: "UNSUPPORTED_ISOLATION",
        message,
    }
}

fn stale(message: &'static str) -> WorkspaceError {
    WorkspaceError {
        code: "STALE_BASE",
        message,
    }
}

fn denied(message: &'static str) -> WorkspaceError {
    WorkspaceError {
        code: "POLICY_DENIED",
        message,
    }
}

fn budget(message: &'static str) -> WorkspaceError {
    WorkspaceError {
        code: "BUDGET_EXCEEDED",
        message,
    }
}

fn path_error(error: Errno) -> WorkspaceError {
    match error {
        Errno::NOSYS | Errno::INVAL => unsupported("secure Linux path resolution is unavailable"),
        _ => denied("workspace or scratch path failed secure resolution"),
    }
}

fn open_dir(root: impl AsFd, path: &Path) -> Result<OwnedFd, WorkspaceError> {
    openat2(
        root,
        path,
        OFlags::RDONLY | OFlags::DIRECTORY | OFlags::CLOEXEC,
        Mode::empty(),
        BENEATH | ResolveFlags::NO_XDEV,
    )
    .map_err(path_error)
}

pub(crate) fn open_root(path: &Path) -> Result<OwnedFd, WorkspaceError> {
    let relative = path
        .strip_prefix("/")
        .map_err(|_| denied("workspace paths must be absolute"))?;
    if relative.as_os_str().is_empty()
        || relative
            .components()
            .any(|c| !matches!(c, Component::Normal(_)))
    {
        return Err(denied(
            "workspace paths must be absolute and stay below the filesystem root",
        ));
    }
    let root = open(
        "/",
        OFlags::PATH | OFlags::DIRECTORY | OFlags::CLOEXEC,
        Mode::empty(),
    )
    .map_err(path_error)?;
    let fd = openat2(
        root,
        relative,
        OFlags::RDONLY | OFlags::DIRECTORY | OFlags::CLOEXEC,
        Mode::empty(),
        BENEATH,
    )
    .map_err(path_error)?;
    // ext*, XFS, btrfs, tmpfs, overlayfs. Do not assume unknown or network mounts are local.
    let fs = fstatfs(&fd).map_err(path_error)?.f_type as u64;
    if !matches!(
        fs,
        0xef53 | 0x58465342 | 0x9123683e | 0x01021994 | 0x794c7630
    ) {
        return Err(unsupported(
            "workspace and scratch require a supported local filesystem",
        ));
    }
    Ok(fd)
}

fn identity(stat: &Stat) -> (u64, u64) {
    (stat.st_dev, stat.st_ino)
}

fn same_file_state(before: &Stat, after: &Stat) -> bool {
    identity(before) == identity(after)
        && before.st_size == after.st_size
        && before.st_mode == after.st_mode
        && before.st_nlink == after.st_nlink
        && before.st_mtime == after.st_mtime
        && before.st_mtime_nsec == after.st_mtime_nsec
        && before.st_ctime == after.st_ctime
        && before.st_ctime_nsec == after.st_ctime_nsec
}

fn source_file(root: impl AsFd, path: &Path) -> Result<(File, Stat), WorkspaceError> {
    let fd = openat2(
        root,
        path,
        OFlags::RDONLY | OFlags::NONBLOCK | OFlags::CLOEXEC,
        Mode::empty(),
        BENEATH | ResolveFlags::NO_XDEV,
    )
    .map_err(path_error)?;
    let metadata = fstat(&fd).map_err(path_error)?;
    if FileType::from_raw_mode(metadata.st_mode) != FileType::RegularFile || metadata.st_nlink != 1
    {
        return Err(denied("snapshots require ordinary, singly linked files"));
    }
    Ok((File::from(fd), metadata))
}

fn create_file(root: impl AsFd, path: &Path) -> Result<File, WorkspaceError> {
    openat2(
        root,
        path,
        OFlags::RDWR | OFlags::CREATE | OFlags::EXCL | OFlags::CLOEXEC,
        FILE_MODE,
        BENEATH | ResolveFlags::NO_XDEV,
    )
    .map(File::from)
    .map_err(path_error)
}

fn create_dir(root: impl AsFd, path: &Path) -> Result<OwnedFd, WorkspaceError> {
    mkdirat(&root, path, PRIVATE).map_err(path_error)?;
    open_dir(root, path)
}

fn mkdir_chain(root: &OwnedFd, path: &Path) -> Result<(), WorkspaceError> {
    let mut parent = open_dir(root, Path::new("."))?;
    for component in path.components() {
        let Component::Normal(name) = component else {
            return Err(denied("invalid snapshot path"));
        };
        match mkdirat(&parent, name, PRIVATE) {
            Ok(()) | Err(Errno::EXIST) => (),
            Err(error) => return Err(path_error(error)),
        }
        parent = open_dir(&parent, Path::new(name))?;
    }
    Ok(())
}

struct PrivateDir {
    path: PathBuf,
    name: String,
    parent: OwnedFd,
    fd: OwnedFd,
}

impl PrivateDir {
    fn new(parent_path: &Path) -> Result<Self, WorkspaceError> {
        let parent = open_root(parent_path)?;
        let metadata = fstat(&parent).map_err(path_error)?;
        if metadata.st_uid != rustix::process::geteuid().as_raw() || metadata.st_mode & 0o077 != 0 {
            return Err(denied(
                "scratch parent must be owned by the broker and private",
            ));
        }
        let mut random = [0_u8; 16];
        getrandom::fill(&mut random)
            .map_err(|_| unsupported("secure scratch randomness is unavailable"))?;
        let name = format!("snapshot-{:032x}", u128::from_be_bytes(random));
        let fd = create_dir(&parent, Path::new(&name))?;
        Ok(Self {
            path: parent_path.join(&name),
            name,
            parent,
            fd,
        })
    }
}

fn remove_contents(root: &OwnedFd, depth: usize) {
    if depth > MAX_DEPTH {
        return;
    }
    let Ok(entries) = Dir::read_from(root) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        if matches!(name.to_bytes(), b"." | b"..") {
            continue;
        }
        let path = Path::new(std::ffi::OsStr::from_bytes(name.to_bytes()));
        if let Ok(child) = open_dir(root, path) {
            remove_contents(&child, depth + 1);
            let _ = unlinkat(root, path, AtFlags::REMOVEDIR);
        } else {
            let _ = unlinkat(root, path, AtFlags::empty());
        }
    }
}

impl Drop for PrivateDir {
    fn drop(&mut self) {
        // Cleanup cannot follow symlinks placed by a scratch task.
        remove_contents(&self.fd, 0);
        if let Ok(current) = open_dir(&self.parent, Path::new(&self.name))
            && let (Ok(expected), Ok(found)) = (fstat(&self.fd), fstat(current))
            && identity(&expected) == identity(&found)
        {
            let _ = unlinkat(&self.parent, self.name.as_str(), AtFlags::REMOVEDIR);
        }
    }
}

/// Capture a supported, byte-exact checkout under a broker-owned private scratch parent.
/// Workspace trust and unsaved editor buffers must be checked by the caller.
pub struct WorkspaceSnapshot {
    scratch: PrivateDir,
    original: PathBuf,
    original_identity: (u64, u64),
    base: String,
    digest: String,
    tracked_paths: Vec<String>,
}

impl WorkspaceSnapshot {
    pub fn create(original: &Path, scratch_parent: &Path) -> Result<Self, WorkspaceError> {
        if scratch_parent.starts_with(original) || original.starts_with(scratch_parent) {
            return Err(denied("workspace and scratch directories must be separate"));
        }
        let source = open_root(original)?;
        let original_identity = identity(&fstat(&source).map_err(path_error)?);
        let gitdir = match open_dir(&source, Path::new(".git")) {
            Ok(dir) => dir,
            Err(WorkspaceError {
                code: "POLICY_DENIED",
                ..
            }) => {
                return Err(unsupported(
                    "workspace must be a clean local Git repository",
                ));
            }
            Err(error) => return Err(error),
        };
        let scratch = PrivateDir::new(scratch_parent)?;
        // The scratch exposed to a task never contains even the sanitized Git metadata.
        let metadata = PrivateDir::new(scratch_parent)?;
        mirror_git(&gitdir, &metadata.fd)?;
        let git = Git {
            metadata: &metadata,
            work: &scratch,
        };
        let base = String::from_utf8(git.run(&["rev-parse", "--verify", "HEAD^{commit}"], None)?)
            .map_err(|_| stale("invalid Git base identity"))?;
        let base = base.trim().to_owned();
        if !hex(&base, 40) {
            return Err(unsupported("only SHA-1 Git repositories are supported"));
        }
        let committed = parse_entries(
            &git.run(&["ls-tree", "-rz", "--full-tree", &base], None)?,
            false,
        )?;
        let indexed = parse_entries(&git.run(&["ls-files", "--stage", "-z"], None)?, true)?;
        if committed != indexed {
            return Err(stale("Git index differs from the committed base"));
        }
        let digest = copy_source(&source, &scratch.fd, &committed)?;
        verify_hashes(&git, &committed)?;
        verify_untracked(&git, &source, &committed)?;
        if original_identity != identity(&fstat(open_root(original)?).map_err(path_error)?) {
            return Err(stale("original workspace identity changed during capture"));
        }
        Ok(Self {
            scratch,
            original: original.to_path_buf(),
            original_identity,
            base,
            digest,
            tracked_paths: committed.keys().cloned().collect(),
        })
    }

    pub fn tracked_paths(&self) -> &[String] {
        &self.tracked_paths
    }

    pub fn root(&self) -> &Path {
        &self.scratch.path
    }
    pub fn original_root(&self) -> &Path {
        &self.original
    }
    pub fn base_commit(&self) -> &str {
        &self.base
    }
    pub fn manifest_digest(&self) -> &str {
        &self.digest
    }

    pub fn verify_original_unchanged(&self) -> Result<(), WorkspaceError> {
        let parent = self
            .scratch
            .path
            .parent()
            .ok_or_else(|| denied("invalid scratch location"))?;
        let fresh = Self::create(&self.original, parent)?;
        if self.original_identity != fresh.original_identity
            || self.base != fresh.base
            || self.digest != fresh.digest
        {
            return Err(stale("original workspace changed since snapshot capture"));
        }
        Ok(())
    }
}

#[derive(Default)]
struct Quota {
    entries: usize,
    bytes: u64,
}

impl Quota {
    fn entry(&mut self, limit: usize) -> Result<(), WorkspaceError> {
        self.entries += 1;
        if self.entries > limit {
            return Err(budget("snapshot entry quota exceeded"));
        }
        Ok(())
    }
    fn size(&mut self, size: i64, limit: u64) -> Result<u64, WorkspaceError> {
        let size = u64::try_from(size).map_err(|_| budget("invalid snapshot file size"))?;
        self.bytes = self
            .bytes
            .checked_add(size)
            .ok_or_else(|| budget("snapshot byte quota exceeded"))?;
        if self.bytes > limit {
            return Err(budget("snapshot byte quota exceeded"));
        }
        Ok(size)
    }
}

fn hex(value: &str, size: usize) -> bool {
    value.len() == size
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || matches!(b, b'a'..=b'f'))
}

fn mirror_git(source: &OwnedFd, target: &OwnedFd) -> Result<(), WorkspaceError> {
    let mut quota = Quota::default();
    for root_file in ["HEAD", "index", "packed-refs"] {
        let path = Path::new(root_file);
        match openat2(
            source,
            path,
            OFlags::PATH | OFlags::CLOEXEC,
            Mode::empty(),
            BENEATH | ResolveFlags::NO_XDEV,
        ) {
            Ok(_) => copy_metadata(source, target, path, &mut quota)?,
            Err(Errno::NOENT) if root_file == "packed-refs" => (),
            Err(Errno::NOENT) => {
                return Err(stale(
                    "Git HEAD or index is missing. Create the initial commit or repair the repository in Source Control.",
                ));
            }
            Err(error) => return Err(path_error(error)),
        }
    }
    for dirname in ["refs", "objects"] {
        let dir = Path::new(dirname);
        let from = open_dir(source, dir)?;
        let to = create_dir(target, dir)?;
        mirror_git_tree(&from, &to, dir, &mut quota)?;
    }
    Ok(())
}

fn mirror_git_tree(
    source: &OwnedFd,
    target: &OwnedFd,
    parent: &Path,
    quota: &mut Quota,
) -> Result<(), WorkspaceError> {
    if parent.components().count() > MAX_DEPTH {
        return Err(budget("Git metadata depth exceeded"));
    }
    for entry in Dir::read_from(source).map_err(path_error)? {
        let entry = entry.map_err(path_error)?;
        let name = entry
            .file_name()
            .to_str()
            .map_err(|_| denied("non-UTF-8 Git metadata"))?;
        if matches!(name, "." | "..") {
            continue;
        }
        quota.entry(MAX_GIT_ENTRIES)?;
        let path = Path::new(name);
        let ty = entry.file_type();
        if parent == Path::new("objects") && name == "info" {
            continue;
        }
        if parent.starts_with("objects") {
            let allowed = if ty == FileType::Directory {
                parent == Path::new("objects") && (name == "pack" || hex(name, 2))
            } else if parent == Path::new("objects/pack") {
                if name.ends_with(".promisor") {
                    return Err(unsupported("partial Git clones are unsupported"));
                }
                name.strip_suffix(".pack")
                    .or_else(|| name.strip_suffix(".idx"))
                    .and_then(|s| s.strip_prefix("pack-"))
                    .is_some_and(|s| hex(s, 40))
            } else {
                parent.components().count() == 2 && hex(name, 38)
            };
            if !allowed {
                continue;
            }
        }
        match ty {
            FileType::Directory => mirror_git_tree(
                &open_dir(source, path)?,
                &create_dir(target, path)?,
                &parent.join(path),
                quota,
            )?,
            FileType::RegularFile => copy_metadata(source, target, path, quota)?,
            _ => return Err(denied("unsupported Git metadata file type")),
        }
    }
    Ok(())
}

fn copy_metadata(
    source: &OwnedFd,
    target: &OwnedFd,
    path: &Path,
    quota: &mut Quota,
) -> Result<(), WorkspaceError> {
    let (file, before) = source_file(source, path)?;
    let expected = quota.size(before.st_size, MAX_GIT_BYTES)?;
    let mut out = create_file(target, path)?;
    let mut reader = file.take(expected + 1);
    let copied =
        std::io::copy(&mut reader, &mut out).map_err(|_| stale("could not copy Git metadata"))?;
    if copied != expected
        || !same_file_state(&before, &fstat(reader.get_ref()).map_err(path_error)?)
    {
        return Err(stale("Git metadata changed during capture"));
    }
    Ok(())
}

struct Git<'a> {
    metadata: &'a PrivateDir,
    work: &'a PrivateDir,
}

impl Git<'_> {
    fn run(&self, args: &[&str], input: Option<File>) -> Result<Vec<u8>, WorkspaceError> {
        let git = openat2(
            CWD,
            GIT,
            OFlags::PATH | OFlags::CLOEXEC,
            Mode::empty(),
            ResolveFlags::NO_SYMLINKS | ResolveFlags::NO_MAGICLINKS,
        )
        .map_err(path_error)?;
        let stat = fstat(git).map_err(path_error)?;
        if stat.st_uid != 0
            || stat.st_mode & 0o022 != 0
            || FileType::from_raw_mode(stat.st_mode) != FileType::RegularFile
        {
            return Err(unsupported("trusted system Git is unavailable"));
        }
        // Only fixed read-only subcommands operate on these private paths, never on the original repository.
        let spawn_guard = crate::SPAWN_LOCK
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let mut child = Command::new(GIT)
            .env_clear()
            .env("LC_ALL", "C")
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("GIT_ATTR_NOSYSTEM", "1")
            .env("GIT_NO_REPLACE_OBJECTS", "1")
            .env("GIT_NO_LAZY_FETCH", "1")
            .env("GIT_OPTIONAL_LOCKS", "0")
            .env("GIT_TERMINAL_PROMPT", "0")
            .current_dir(&self.work.path)
            .arg("--git-dir")
            .arg(&self.metadata.path)
            .arg("--work-tree")
            .arg(&self.work.path)
            .args([
                "-c",
                "protocol.allow=never",
                "-c",
                "core.fsmonitor=false",
                "-c",
                "core.hooksPath=/dev/null",
                "-c",
                "core.attributesFile=/dev/null",
            ])
            .args(args)
            .stdin(input.map_or_else(Stdio::null, Stdio::from))
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| unsupported("could not start trusted system Git"))?;
        drop(spawn_guard);
        let stdout = child.stdout.take().expect("piped Git stdout");
        let reader = std::thread::spawn(move || {
            let mut output = Vec::new();
            stdout.take(MAX_GIT_OUTPUT + 1).read_to_end(&mut output)?;
            Ok::<_, std::io::Error>(output)
        });
        let deadline = Instant::now() + Duration::from_secs(15);
        let status = loop {
            match child.try_wait() {
                Ok(Some(status)) => break Some(status),
                Ok(None) if Instant::now() < deadline => {
                    std::thread::sleep(Duration::from_millis(10))
                }
                _ => {
                    let _ = child.kill();
                    let _ = child.wait();
                    break None;
                }
            }
        };
        let output = reader
            .join()
            .map_err(|_| unsupported("could not read trusted Git output"))?
            .map_err(|_| unsupported("could not read trusted Git output"))?;
        if output.len() as u64 > MAX_GIT_OUTPUT {
            return Err(budget("Git snapshot output quota exceeded"));
        }
        if status.is_some_and(|s| {
            s.success() || (s.code() == Some(1) && args.first() == Some(&"check-ignore"))
        }) {
            Ok(output)
        } else {
            Err(stale("Git could not validate the bounded clean workspace"))
        }
    }

    fn input(&self, name: &str, data: &[u8]) -> Result<File, WorkspaceError> {
        let mut file = create_file(&self.metadata.fd, Path::new(name))?;
        file.write_all(data)
            .and_then(|_| file.rewind())
            .map_err(|_| unsupported("could not stage Git input"))?;
        Ok(file)
    }
}

#[derive(Debug, Eq, PartialEq)]
struct Entry {
    oid: String,
    executable: bool,
}

fn validate_source_path(path: &str) -> Result<(), WorkspaceError> {
    if path.len() > 4095
        || path.split('/').count() > MAX_DEPTH
        || path.split('/').any(|p| {
            p.is_empty()
                || matches!(p, "." | "..")
                || p.eq_ignore_ascii_case(".git")
                || p.contains('\\')
                || p.chars().any(char::is_control)
        })
    {
        return Err(denied("unsupported snapshot path"));
    }
    Ok(())
}

fn sensitive(path: &str) -> bool {
    path.split('/').any(|part| {
        let part = part.to_ascii_lowercase();
        matches!(
            part.as_str(),
            ".env"
                | ".ssh"
                | ".aws"
                | ".gnupg"
                | ".netrc"
                | ".npmrc"
                | ".pypirc"
                | ".git-credentials"
                | "credentials.json"
                | "id_rsa"
                | "id_ed25519"
        ) || part.starts_with(".env.")
            || [".pem", ".p12", ".pfx", ".key"]
                .iter()
                .any(|ext| part.ends_with(ext))
    })
}

fn parse_entries(data: &[u8], index: bool) -> Result<BTreeMap<String, Entry>, WorkspaceError> {
    let data = std::str::from_utf8(data).map_err(|_| denied("snapshot paths must be UTF-8"))?;
    let mut entries = BTreeMap::new();
    for record in data.split_terminator('\0') {
        if entries.len() == MAX_FILES {
            return Err(budget("snapshot tracked-file quota exceeded"));
        }
        let (header, path) = record
            .split_once('\t')
            .ok_or_else(|| stale("invalid Git listing"))?;
        validate_source_path(path)?;
        if sensitive(path) {
            return Err(denied(
                "tracked credential path is excluded by snapshot policy",
            ));
        }
        let mut header = header.split(' ');
        let executable = match header.next() {
            Some("100644") => false,
            Some("100755") => true,
            _ => {
                return Err(denied(
                    "tracked symlinks, submodules and special files are unsupported",
                ));
            }
        };
        let (oid, kind) = if index {
            (header.next(), header.next())
        } else {
            let kind = header.next();
            (header.next(), kind)
        };
        let oid = oid
            .filter(|s| hex(s, 40))
            .ok_or_else(|| stale("invalid Git object identity"))?;
        if kind != Some(if index { "0" } else { "blob" }) || header.next().is_some() {
            return Err(stale("non-clean Git index or unsupported Git tree"));
        }
        if entries
            .insert(
                path.to_owned(),
                Entry {
                    oid: oid.to_owned(),
                    executable,
                },
            )
            .is_some()
        {
            return Err(stale("duplicate Git path"));
        }
    }
    Ok(entries)
}

fn copy_source(
    source: &OwnedFd,
    scratch: &OwnedFd,
    entries: &BTreeMap<String, Entry>,
) -> Result<String, WorkspaceError> {
    let mut quota = Quota::default();
    let mut manifest = Sha256::new();
    manifest.update(b"agent-studio/snapshot-manifest/v1\0");
    for (path, entry) in entries {
        let relative = Path::new(path);
        let (file, before) = source_file(source, relative)?;
        let size = quota.size(before.st_size, MAX_SOURCE_BYTES)?;
        if size > MAX_FILE_BYTES {
            return Err(budget("snapshot file exceeds size limit"));
        }
        if (before.st_mode & 0o100 != 0) != entry.executable {
            return Err(stale("tracked file executable bit differs from Git"));
        }
        let mut data = Vec::new();
        let mut reader = file.take(size + 1);
        reader
            .read_to_end(&mut data)
            .map_err(|_| stale("could not read tracked file"))?;
        if data.len() as u64 != size
            || !same_file_state(&before, &fstat(reader.get_ref()).map_err(path_error)?)
        {
            return Err(stale("tracked file changed during capture"));
        }
        // Assets are opaque data, not model text or patch content. Scan raw bytes so a
        // non-UTF-8 prefix cannot conceal a private-key header from snapshot policy.
        if data.split(|byte| *byte == b'\n').any(|line| {
            line.windows(b"-----BEGIN ".len())
                .any(|w| w == b"-----BEGIN ")
                && line
                    .windows(b"PRIVATE KEY-----".len())
                    .any(|w| w == b"PRIVATE KEY-----")
        }) {
            return Err(denied("private key content is excluded by snapshot policy"));
        }
        let opaque = std::str::from_utf8(&data).is_err() || data.contains(&0);
        if opaque && entry.executable {
            return Err(denied("executable binary content is unsupported"));
        }
        mkdir_chain(
            scratch,
            relative
                .parent()
                .ok_or_else(|| denied("invalid tracked path"))?,
        )?;
        let mut out = create_file(scratch, relative)?;
        out.write_all(&data)
            .map_err(|_| unsupported("could not write scratch snapshot"))?;
        if entry.executable {
            fchmod(&out, PRIVATE).map_err(path_error)?;
        }
        manifest.update((path.len() as u64).to_be_bytes());
        manifest.update(path.as_bytes());
        manifest.update([u8::from(entry.executable)]);
        manifest.update(size.to_be_bytes());
        manifest.update(Sha256::digest(data));
    }
    Ok(format!("{:x}", manifest.finalize()))
}

fn verify_hashes(git: &Git<'_>, entries: &BTreeMap<String, Entry>) -> Result<(), WorkspaceError> {
    let mut list = Vec::new();
    for path in entries.keys() {
        list.extend_from_slice(b"./");
        list.extend_from_slice(path.as_bytes());
        list.push(b'\n');
    }
    let input = git.input("tracked-input", &list)?;
    let output = git.run(
        &["hash-object", "--no-filters", "--stdin-paths"],
        Some(input),
    )?;
    let actual = std::str::from_utf8(&output).map_err(|_| stale("invalid Git hash output"))?;
    if !actual
        .lines()
        .eq(entries.values().map(|entry| entry.oid.as_str()))
    {
        return Err(stale("working tree bytes differ from the committed base"));
    }
    Ok(())
}

fn verify_untracked(
    git: &Git<'_>,
    source: &OwnedFd,
    tracked: &BTreeMap<String, Entry>,
) -> Result<(), WorkspaceError> {
    let mut parents = BTreeSet::from([Path::new("")]);
    for path in tracked.keys() {
        parents.extend(Path::new(path).ancestors().skip(1));
    }
    let mut extras = BTreeSet::new();
    let mut quota = Quota::default();
    for parent in &parents {
        let scan = if parent.as_os_str().is_empty() {
            Path::new(".")
        } else {
            parent
        };
        let dir = open_dir(source, scan)?;
        for entry in Dir::read_from(&dir).map_err(path_error)? {
            let entry = entry.map_err(path_error)?;
            let name = entry
                .file_name()
                .to_str()
                .map_err(|_| denied("untracked path is not UTF-8"))?;
            if matches!(name, "." | "..") || (parent.as_os_str().is_empty() && name == ".git") {
                continue;
            }
            quota.entry(MAX_GIT_ENTRIES)?;
            let path = parent.join(name);
            let path_str = path
                .to_str()
                .ok_or_else(|| denied("untracked path is not UTF-8"))?;
            if parents.contains(path.as_path()) || tracked.contains_key(path_str) {
                continue;
            }
            validate_source_path(path_str)?;
            let path_str = if entry.file_type() == FileType::Directory {
                format!("{path_str}/")
            } else {
                path_str.to_owned()
            };
            extras.insert(path_str);
        }
    }
    if extras.is_empty() {
        return Ok(());
    }
    let input: Vec<u8> = extras.iter().flat_map(|p| p.bytes().chain([0])).collect();
    if input.len() as u64 > MAX_GIT_OUTPUT {
        return Err(budget("untracked path quota exceeded"));
    }
    let ignored = git.run(
        &["check-ignore", "--no-index", "--stdin", "-z"],
        Some(git.input("ignored-input", &input)?),
    )?;
    let ignored = std::str::from_utf8(&ignored).map_err(|_| stale("invalid Git ignore output"))?;
    let ignored: BTreeSet<_> = ignored.split_terminator('\0').collect();
    for extra in &extras {
        // Git does not track or report empty folders, so they are not source content.
        if !ignored.contains(extra.as_str())
            && !(extra.ends_with('/')
                && only_empty_dirs(
                    source,
                    Path::new(extra.trim_end_matches('/')),
                    &mut quota,
                    0,
                )?)
        {
            return Err(stale(
                "untracked workspace content is not ignored by committed rules",
            ));
        }
    }
    Ok(())
}

/// Bounded, no-symlink check that a folder holds nothing except (nested) empty folders.
fn only_empty_dirs(
    source: &OwnedFd,
    path: &Path,
    quota: &mut Quota,
    depth: usize,
) -> Result<bool, WorkspaceError> {
    if depth >= 32 {
        return Ok(false);
    }
    let dir = open_dir(source, path)?;
    for entry in Dir::read_from(&dir).map_err(path_error)? {
        let entry = entry.map_err(path_error)?;
        let name = entry
            .file_name()
            .to_str()
            .map_err(|_| denied("untracked path is not UTF-8"))?;
        if matches!(name, "." | "..") {
            continue;
        }
        quota.entry(MAX_GIT_ENTRIES)?;
        if entry.file_type() != FileType::Directory
            || !only_empty_dirs(source, &path.join(name), quota, depth + 1)?
        {
            return Ok(false);
        }
    }
    Ok(true)
}
