//! Neutral, explicitly scoped text input for a future broker-contained harness.
//!
//! This is data preparation only: no launcher, network, credentials, policy grant or provider
//! route. Never mount the mutable task scratch as evidence for a read-only harness.
use super::*;
use serde::Serialize;

const MAX_CONTEXT_FILES: usize = 8;
const MAX_CONTEXT_FILE_BYTES: u64 = 16 * 1024;
const MAX_CONTEXT_SOURCE_BYTES: usize = 128 * 1024;
const MAX_CONTEXT_BUNDLE_BYTES: usize = 256 * 1024;
const CONTEXT_FILE: &str = "context.json";

#[derive(Clone, Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ScopedContextFile {
    pub path: String,
    pub sha256: String,
}

/// Broker-owned projection. Only a neutral JSON data file is present; source names never become
/// discoverable instruction/config/executable files in the child-visible filesystem.
pub struct ScopedContext {
    directory: PrivateDir,
    bundle_digest: String,
    base_commit: String,
    manifest_digest: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ContextBundle<'a> {
    version: u8,
    base_commit: &'a str,
    base_manifest_hash: &'a str,
    files: Vec<ContextText>,
}
#[derive(Serialize)]
struct ContextText {
    path: String,
    sha256: String,
    text: String,
}

impl WorkspaceSnapshot {
    /// Prepare an exact subset from a fresh, supported original-base snapshot. The existing
    /// full snapshot validation remains authoritative; this helper does not trust mutable task
    /// scratch or a caller-authored excerpt. A future launch still needs its bound receipt and
    /// immediate base/context revalidation through the existing broker.
    pub fn scoped_context(
        &self,
        scope: &[ScopedContextFile],
    ) -> Result<ScopedContext, WorkspaceError> {
        if scope.is_empty() || scope.len() > MAX_CONTEXT_FILES {
            return Err(budget(
                "harness context requires one to eight selected files",
            ));
        }
        let mut paths = BTreeSet::new();
        for file in scope {
            validate_source_path(&file.path)?;
            if file.path.len() > 240
                || sensitive(&file.path)
                || !hex(&file.sha256, 64)
                || !self.tracked_paths.contains(&file.path)
                || !paths.insert(file.path.to_ascii_lowercase())
            {
                return Err(denied("invalid or duplicate harness context scope"));
            }
        }
        let parent = self
            .scratch
            .path
            .parent()
            .ok_or_else(|| denied("invalid snapshot scratch parent"))?;
        let fresh = Self::create(&self.original, parent)?;
        if self.original_identity != fresh.original_identity
            || self.base != fresh.base
            || self.digest != fresh.digest
        {
            return Err(stale("harness context original base changed"));
        }
        let mut selected: Vec<_> = scope.iter().collect();
        selected.sort_by(|a, b| a.path.cmp(&b.path));
        let mut files = Vec::with_capacity(selected.len());
        let mut source_bytes = 0usize;
        for selected in selected {
            let (file, before) = source_file(&fresh.scratch.fd, Path::new(&selected.path))?;
            let size = u64::try_from(before.st_size)
                .map_err(|_| budget("invalid harness context file size"))?;
            if size > MAX_CONTEXT_FILE_BYTES {
                return Err(budget("selected harness context file exceeds 16 KiB"));
            }
            let mut reader = file.take(size + 1);
            let mut data = Vec::with_capacity(size as usize);
            reader
                .read_to_end(&mut data)
                .map_err(|_| stale("harness context source could not be read"))?;
            if data.len() as u64 != size
                || !same_file_state(&before, &fstat(reader.get_ref()).map_err(path_error)?)
                || format!("{:x}", Sha256::digest(&data)) != selected.sha256
            {
                return Err(stale("harness context source hash or identity changed"));
            }
            source_bytes = source_bytes
                .checked_add(data.len())
                .ok_or_else(|| budget("harness context source budget exceeded"))?;
            if source_bytes > MAX_CONTEXT_SOURCE_BYTES {
                return Err(budget("harness context source budget exceeded"));
            }
            let text = String::from_utf8(data)
                .map_err(|_| denied("harness context requires supported UTF-8 text"))?;
            if text.contains('\0') {
                return Err(denied("harness context excludes binary content"));
            }
            files.push(ContextText {
                path: selected.path.clone(),
                sha256: selected.sha256.clone(),
                text,
            });
        }
        let bytes = serde_json::to_vec(&ContextBundle {
            version: 1,
            base_commit: &self.base,
            base_manifest_hash: &self.digest,
            files,
        })
        .map_err(|_| unsupported("harness context serialization failed"))?;
        if bytes.len() > MAX_CONTEXT_BUNDLE_BYTES {
            return Err(budget("serialized harness context exceeds 256 KiB"));
        }
        let directory = PrivateDir::new(parent)?;
        let mut file = create_file(&directory.fd, Path::new(CONTEXT_FILE))?;
        file.write_all(&bytes)
            .and_then(|_| file.sync_all())
            .map_err(|_| unsupported("harness context bundle could not be staged"))?;
        fchmod(&file, Mode::RUSR).map_err(path_error)?;
        let context = ScopedContext {
            directory,
            bundle_digest: format!("{:x}", Sha256::digest(&bytes)),
            base_commit: self.base.clone(),
            manifest_digest: self.digest.clone(),
        };
        context.verify_integrity()?;
        Ok(context)
    }
}

impl ScopedContext {
    pub fn input(&self) -> Result<String, WorkspaceError> {
        self.verify_integrity()?;
        let (file, _) = source_file(&self.directory.fd, Path::new(CONTEXT_FILE))?;
        let mut bytes = Vec::new();
        file.take(MAX_CONTEXT_BUNDLE_BYTES as u64 + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| stale("context input unavailable"))?;
        if bytes.len() > MAX_CONTEXT_BUNDLE_BYTES
            || format!("{:x}", Sha256::digest(&bytes)) != self.bundle_digest
        {
            return Err(stale("context input changed"));
        }
        String::from_utf8(bytes).map_err(|_| stale("context input is not text"))
    }
    pub fn base_commit(&self) -> &str {
        &self.base_commit
    }
    pub fn manifest_digest(&self) -> &str {
        &self.manifest_digest
    }
    pub fn root(&self) -> &Path {
        &self.directory.path
    }
    /// SHA256 of the exact serialized version 1 bundle, not a permission/approval token.
    pub fn bundle_digest(&self) -> &str {
        &self.bundle_digest
    }
    pub fn verify_integrity(&self) -> Result<(), WorkspaceError> {
        let current = open_dir(&self.directory.parent, Path::new(&self.directory.name))?;
        let expected = fstat(&self.directory.fd).map_err(path_error)?;
        let observed = fstat(&current).map_err(path_error)?;
        if identity(&expected) != identity(&observed)
            || observed.st_mode & 0o7777 != 0o700
            || observed.st_uid != rustix::process::geteuid().as_raw()
        {
            return Err(stale("harness context directory identity changed"));
        }
        let mut found = false;
        for entry in Dir::read_from(&current).map_err(path_error)? {
            let entry = entry.map_err(path_error)?;
            let name = entry.file_name().to_bytes();
            if matches!(name, b"." | b"..") {
                continue;
            }
            if name != CONTEXT_FILE.as_bytes() || found {
                return Err(stale(
                    "harness context contains unexpected filesystem entries",
                ));
            }
            found = true;
        }
        if !found {
            return Err(stale("harness context bundle is missing"));
        }
        let (file, before) = source_file(&current, Path::new(CONTEXT_FILE))?;
        if before.st_mode & 0o7777 != 0o400
            || before.st_uid != rustix::process::geteuid().as_raw()
            || before.st_size < 0
            || before.st_size as usize > MAX_CONTEXT_BUNDLE_BYTES
        {
            return Err(stale("harness context bundle metadata changed"));
        }
        let mut reader = file.take(MAX_CONTEXT_BUNDLE_BYTES as u64 + 1);
        let mut bytes = Vec::with_capacity(before.st_size as usize);
        reader
            .read_to_end(&mut bytes)
            .map_err(|_| stale("harness context bundle could not be read"))?;
        if bytes.len() as i64 != before.st_size
            || !same_file_state(&before, &fstat(reader.get_ref()).map_err(path_error)?)
            || format!("{:x}", Sha256::digest(bytes)) != self.bundle_digest
        {
            return Err(stale("harness context bundle integrity failed"));
        }
        Ok(())
    }
}
