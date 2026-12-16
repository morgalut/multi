//! Prepared immutable transactions survive crashes. Recovery is explicit and checks every byte.
use super::*;
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PendingTransaction {
    pub id: String,
    pub revision: PatchRevision,
    pub root_identity: (u64, u64),
    pub direction: String,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TransactionStatus {
    pub state: String,
    pub transaction_id: Option<String>,
    pub revision_id: Option<String>,
    pub observed_state_digest: String,
}
fn matches(
    content: &Option<Content>,
    digest: &Option<String>,
    executable: Option<bool>,
    permissions: Option<u32>,
) -> bool {
    match (content, digest, executable, permissions) {
        (None, None, None, None) => true,
        (Some(c), Some(h), Some(x), Some(mode)) => {
            hash(&c.bytes) == *h && c.executable == x && c.permissions == mode
        }
        _ => false,
    }
}
fn stage_name(id: &str, index: usize) -> String {
    format!(".agentstudio-patch-{id}-{index}")
}
/// Open the target's folder, or `None` when it does not exist (then the target is absent too).
fn parent(root: &OwnedFd, path: &str) -> Result<Option<(OwnedFd, String)>, RpcError> {
    let Some(fd) = existing_parent(root, path)? else {
        return Ok(None);
    };
    let leaf = Path::new(path)
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or_else(invalid)?;
    let mut count = 0;
    for e in Dir::read_from(&fd).map_err(io_error)? {
        let e = e.map_err(io_error)?;
        let name = e.file_name().to_str().map_err(|_| invalid())?;
        count += 1;
        if count > 16384 || name != leaf && name.eq_ignore_ascii_case(leaf) {
            return Err(invalid());
        }
    }
    Ok(Some((fd, leaf.into())))
}
/// The target's bytes and this transaction's stage file; both absent when the folder is absent.
fn target(
    root: &OwnedFd,
    path: &str,
    stage: &str,
) -> Result<(Option<Content>, Option<Content>), RpcError> {
    match parent(root, path)? {
        None => Ok((None, None)),
        Some((dir, name)) => Ok((
            read_file(&dir, Path::new(&name), FILE_LIMIT)?,
            read_file(&dir, Path::new(stage), FILE_LIMIT)?,
        )),
    }
}
impl PatchStore {
    fn transaction_used(&self, transaction_id: &str) -> Result<bool, RpcError> {
        let prefix = format!("history-{transaction_id}-");
        for e in Dir::read_from(&self.fd).map_err(io_error)? {
            let e = e.map_err(io_error)?;
            let name = e.file_name().to_str().map_err(|_| invalid())?;
            if name.starts_with(&prefix) && name.ends_with(".json") {
                return Ok(true);
            }
        }
        Ok(false)
    }
    pub fn pending(&self) -> Result<Option<PendingTransaction>, RpcError> {
        let Some(file) = read_file(&self.fd, Path::new("pending.json"), 64 * 1024)? else {
            return Ok(None);
        };
        let transaction: PendingTransaction =
            serde_json::from_slice(&file.bytes).map_err(io_error)?;
        if !uuid(&transaction.id)
            || !["apply", "rollback"].contains(&transaction.direction.as_str())
            || transaction.revision.digest()?
                != self.revision(&transaction.revision.id)?.digest()?
        {
            return Err(conflict());
        }
        Ok(Some(transaction))
    }
    pub fn state(&self, revision_id: &str) -> Result<String, RpcError> {
        if let Some(p) = self.pending()?
            && p.revision.id == revision_id
        {
            return Ok("recovery_required".into());
        }
        let mut state = "review_pending";
        for e in Dir::read_from(&self.fd).map_err(io_error)? {
            let e = e.map_err(io_error)?;
            let n = e.file_name().to_str().map_err(|_| invalid())?;
            if n.starts_with("history-") && n.ends_with(".json") {
                let bytes = read_file(&self.fd, Path::new(n), 64 * 1024)?
                    .ok_or_else(conflict)?
                    .bytes;
                let p: PendingTransaction = serde_json::from_slice(&bytes).map_err(io_error)?;
                if p.revision.id == revision_id {
                    if n.ends_with("-rolled_back.json") {
                        return Ok("rolled_back".into());
                    }
                    if n.ends_with("-applied.json") {
                        state = "applied";
                    }
                }
            }
        }
        if state == "review_pending" {
            let revision = self.revision(revision_id)?;
            if self
                .revisions()?
                .iter()
                .any(|r| r.patch_id == revision.patch_id && r.revision > revision.revision)
            {
                state = "superseded";
            }
        }
        Ok(state.into())
    }
    fn root(&self, p: &PendingTransaction) -> Result<OwnedFd, RpcError> {
        let root = crate::workspace::open_root(&self.original).map_err(io_error)?;
        let stat = fstat(&root).map_err(io_error)?;
        if (stat.st_dev, stat.st_ino) != p.root_identity {
            return Err(stale());
        }
        Ok(root)
    }
    fn observations(&self, p: &PendingTransaction) -> Result<serde_json::Value, RpcError> {
        let root = self.root(p)?;
        let mut rows = Vec::new();
        for (i, f) in p.revision.files.iter().enumerate() {
            let (current, staged) = target(&root, &f.path, &stage_name(&p.id, i))?;
            rows.push(serde_json::json!({"path":f.path,"current":current.as_ref().map(|c|(hash(&c.bytes),c.permissions)),"staged":staged.as_ref().map(|c|(hash(&c.bytes),c.permissions))}));
        }
        Ok(
            serde_json::json!({"transactionId":p.id,"revisionDigest":p.revision.digest()?,"rootIdentity":p.root_identity,"files":rows}),
        )
    }
    pub fn status(&self) -> Result<TransactionStatus, RpcError> {
        match self.pending()? {
            None => Ok(TransactionStatus {
                state: "idle".into(),
                transaction_id: None,
                revision_id: None,
                observed_state_digest: hash(b"idle"),
            }),
            Some(p) => {
                let value = self.observations(&p)?;
                Ok(TransactionStatus {
                    state: "recovery_required".into(),
                    transaction_id: Some(p.id),
                    revision_id: Some(p.revision.id),
                    observed_state_digest: hash(&serde_json::to_vec(&value).map_err(io_error)?),
                })
            }
        }
    }
    fn preflight(&self, p: &PendingTransaction, recovery: bool) -> Result<(), RpcError> {
        let root = self.root(p)?;
        for (i, f) in p.revision.files.iter().enumerate() {
            let (current, staged) = target(&root, &f.path, &stage_name(&p.id, i))?;
            if !matches(&current, &f.before_hash, f.before_executable, f.before_mode)
                && (!recovery
                    || !matches(&current, &f.after_hash, f.after_executable, f.after_mode))
            {
                return Err(stale());
            }
            if let Some(staged) = staged
                && (!recovery || !self.own_stage(f, &staged)?)
            {
                return Err(conflict());
            }
            for h in f.before_hash.iter().chain(f.after_hash.iter()) {
                self.blob(h)?;
            }
        }
        Ok(())
    }
    /// A stage file belongs to this transaction when it holds an approved version, or the start of one
    /// still carrying the private creation mode (a write interrupted before completion).
    fn own_stage(&self, f: &PatchFile, staged: &Content) -> Result<bool, RpcError> {
        let copy = Some(staged.clone());
        if matches(&copy, &f.before_hash, f.before_executable, f.before_mode)
            || matches(&copy, &f.after_hash, f.after_executable, f.after_mode)
        {
            return Ok(true);
        }
        if staged.permissions == 0o600 {
            for h in f.before_hash.iter().chain(f.after_hash.iter()) {
                if self.blob(h)?.starts_with(&staged.bytes) {
                    return Ok(true);
                }
            }
        }
        Ok(false)
    }
    fn cleanup_stage(
        &self,
        p: &PendingTransaction,
        index: usize,
        dir: &OwnedFd,
    ) -> Result<(), RpcError> {
        let name = stage_name(&p.id, index);
        let staged = read_file(dir, Path::new(&name), FILE_LIMIT)?;
        let f = &p.revision.files[index];
        if let Some(staged) = staged {
            if !self.own_stage(f, &staged)? {
                return Err(conflict());
            }
            unlinkat(dir, name.as_str(), AtFlags::empty()).map_err(io_error)?;
            fsync(dir).map_err(io_error)?;
        }
        Ok(())
    }
    fn complete(
        &self,
        p: &PendingTransaction,
        state: &str,
        record: &mut impl FnMut(&str, &PendingTransaction, usize) -> Result<(), RpcError>,
    ) -> Result<(), RpcError> {
        let root = self.root(p)?;
        for (i, f) in p.revision.files.iter().enumerate() {
            let (actual, _) = target(&root, &f.path, &stage_name(&p.id, i))?;
            let (expected, mode, permissions) = if state == "applied" {
                (&f.after_hash, f.after_executable, f.after_mode)
            } else {
                (&f.before_hash, f.before_executable, f.before_mode)
            };
            if !matches(&actual, expected, mode, permissions) {
                return Err(stale());
            }
            if let Some((dir, _)) = parent(&root, &f.path)? {
                self.cleanup_stage(p, i, &dir)?;
            }
        }
        record(state, p, p.revision.files.len())?;
        renameat_with(
            &self.fd,
            "pending.json",
            &self.fd,
            format!("history-{}-{state}.json", p.id),
            RenameFlags::NOREPLACE,
        )
        .map_err(io_error)?;
        fsync(&self.fd).map_err(io_error)
    }
    pub fn apply(
        &self,
        snapshot: &WorkspaceSnapshot,
        revision_id: &str,
        transaction_id: &str,
        mut record: impl FnMut(&str, &PendingTransaction, usize) -> Result<(), RpcError>,
    ) -> Result<(), RpcError> {
        if snapshot.original_root() != self.original {
            return Err(stale());
        }
        if !uuid(transaction_id)
            || self.pending()?.is_some()
            || self.transaction_used(transaction_id)?
            || self.state(revision_id)? != "review_pending"
        {
            return Err(conflict());
        }
        let revision = self.revision(revision_id)?;
        self.latest(&revision)?;
        self.require_tests(&revision)?;
        if revision.base_manifest_hash != snapshot.manifest_digest()
            || revision.base_commit != snapshot.base_commit()
        {
            return Err(stale());
        }
        snapshot.verify_original_unchanged().map_err(|_| stale())?;
        let root = crate::workspace::open_root(&self.original).map_err(io_error)?;
        let stat = fstat(&root).map_err(io_error)?;
        let p = PendingTransaction {
            id: transaction_id.into(),
            revision,
            root_identity: (stat.st_dev, stat.st_ino),
            direction: "apply".into(),
        };
        self.preflight(&p, false)?;
        create_record(
            &self.fd,
            "pending.json",
            &serde_json::to_vec(&p).map_err(io_error)?,
        )?;
        record("prepared", &p, 0)?;
        for (i, f) in p.revision.files.iter().enumerate() {
            let root = self.root(&p)?;
            // Reached only after exact source approval, every check and a durable recovery record.
            // Folder names derive from that immutable revision.
            if f.after_hash.is_some() {
                ensure_parent_dirs(&root, &f.path, 0o755)?;
            }
            let (dir, name) = parent(&root, &f.path)?.ok_or_else(stale)?;
            let stage = stage_name(&p.id, i);
            if !matches(
                &read_file(&dir, Path::new(&name), FILE_LIMIT)?,
                &f.before_hash,
                f.before_executable,
                f.before_mode,
            ) {
                return Err(stale());
            }
            match &f.after_hash {
                Some(digest) => {
                    create_file(
                        &dir,
                        Path::new(&stage),
                        &self.blob(digest)?,
                        f.after_mode.unwrap_or(0o644),
                    )?;
                    let flag = if f.before_hash.is_some() {
                        RenameFlags::EXCHANGE
                    } else {
                        RenameFlags::NOREPLACE
                    };
                    renameat_with(&dir, stage.as_str(), &dir, name.as_str(), flag)
                        .map_err(io_error)?;
                    if f.before_hash.is_some()
                        && !matches(
                            &read_file(&dir, Path::new(&stage), FILE_LIMIT)?,
                            &f.before_hash,
                            f.before_executable,
                            f.before_mode,
                        )
                    {
                        return Err(stale());
                    }
                }
                None => {
                    renameat_with(
                        &dir,
                        name.as_str(),
                        &dir,
                        stage.as_str(),
                        RenameFlags::NOREPLACE,
                    )
                    .map_err(io_error)?;
                    if !matches(
                        &read_file(&dir, Path::new(&stage), FILE_LIMIT)?,
                        &f.before_hash,
                        f.before_executable,
                        f.before_mode,
                    ) {
                        return Err(stale());
                    }
                }
            }
            fsync(&dir).map_err(io_error)?;
            record("file_applied", &p, i)?;
        }
        self.complete(&p, "applied", &mut record)
    }
    pub fn recover(
        &self,
        transaction_id: &str,
        observed: &str,
        operation: &str,
        mut record: impl FnMut(&str, &PendingTransaction, usize) -> Result<(), RpcError>,
    ) -> Result<(), RpcError> {
        let p = self.pending()?.ok_or_else(conflict)?;
        let status = self.status()?;
        if p.id != transaction_id
            || status.observed_state_digest != observed
            || !["rollback", "finalize"].contains(&operation)
        {
            return Err(stale());
        }
        self.preflight(&p, true)?;
        if operation == "finalize" {
            return self.complete(&p, "applied", &mut record);
        }
        let root = self.root(&p)?;
        for (i, f) in p.revision.files.iter().enumerate().rev() {
            let (dir, name) = match parent(&root, &f.path)? {
                Some(found) => found,
                // The folder is gone, and with it the file this patch added: already undone.
                None if f.before_hash.is_none() => continue,
                None => {
                    ensure_parent_dirs(&root, &f.path, 0o755)?;
                    parent(&root, &f.path)?.ok_or_else(stale)?
                }
            };
            let current = read_file(&dir, Path::new(&name), FILE_LIMIT)?;
            if matches(&current, &f.before_hash, f.before_executable, f.before_mode) {
                self.cleanup_stage(&p, i, &dir)?;
                continue;
            }
            if !matches(&current, &f.after_hash, f.after_executable, f.after_mode) {
                return Err(stale());
            }
            self.cleanup_stage(&p, i, &dir)?;
            let stage = stage_name(&p.id, i);
            match &f.before_hash {
                Some(digest) => {
                    create_file(
                        &dir,
                        Path::new(&stage),
                        &self.blob(digest)?,
                        f.before_mode.unwrap_or(0o644),
                    )?;
                    let flag = if f.after_hash.is_some() {
                        RenameFlags::EXCHANGE
                    } else {
                        RenameFlags::NOREPLACE
                    };
                    renameat_with(&dir, stage.as_str(), &dir, name.as_str(), flag)
                        .map_err(io_error)?;
                    if f.after_hash.is_some()
                        && !matches(
                            &read_file(&dir, Path::new(&stage), FILE_LIMIT)?,
                            &f.after_hash,
                            f.after_executable,
                            f.after_mode,
                        )
                    {
                        return Err(stale());
                    }
                }
                None => {
                    renameat_with(
                        &dir,
                        name.as_str(),
                        &dir,
                        stage.as_str(),
                        RenameFlags::NOREPLACE,
                    )
                    .map_err(io_error)?;
                    if !matches(
                        &read_file(&dir, Path::new(&stage), FILE_LIMIT)?,
                        &f.after_hash,
                        f.after_executable,
                        f.after_mode,
                    ) {
                        return Err(stale());
                    }
                }
            }
            fsync(&dir).map_err(io_error)?;
            record("file_rolled_back", &p, i)?;
        }
        self.complete(&p, "rolled_back", &mut record)
    }
    pub fn prepare_rollback(
        &self,
        revision_id: &str,
        transaction_id: &str,
    ) -> Result<TransactionStatus, RpcError> {
        if !uuid(transaction_id)
            || self.pending()?.is_some()
            || self.transaction_used(transaction_id)?
            || self.state(revision_id)? != "applied"
        {
            return Err(conflict());
        }
        let revision = self.revision(revision_id)?;
        let root = crate::workspace::open_root(&self.original).map_err(io_error)?;
        let stat = fstat(&root).map_err(io_error)?;
        let p = PendingTransaction {
            id: transaction_id.into(),
            revision,
            root_identity: (stat.st_dev, stat.st_ino),
            direction: "rollback".into(),
        };
        self.preflight(&p, true)?;
        for f in &p.revision.files {
            let (current, _) = target(&root, &f.path, &stage_name(&p.id, 0))?;
            if !matches(&current, &f.after_hash, f.after_executable, f.after_mode) {
                return Err(stale());
            }
        }
        create_record(
            &self.fd,
            "pending.json",
            &serde_json::to_vec(&p).map_err(io_error)?,
        )?;
        self.status()
    }
    /// Discard only an untouched rollback *preparation*. This never changes original
    /// files, deletes staging files, or abandons an interrupted apply/recovery.
    pub fn cancel_prepared_rollback(&self, transaction_id: &str) -> Result<bool, RpcError> {
        let Some(p) = self.pending()? else {
            return Ok(false);
        };
        if p.id != transaction_id || p.direction != "rollback" {
            return Ok(false);
        }
        let root = self.root(&p)?;
        for (i, f) in p.revision.files.iter().enumerate() {
            let (current, staged) = target(&root, &f.path, &stage_name(&p.id, i))?;
            if !matches(&current, &f.after_hash, f.after_executable, f.after_mode)
                || staged.is_some()
            {
                return Ok(false);
            }
        }
        renameat_with(
            &self.fd,
            "pending.json",
            &self.fd,
            format!("history-{}-abandoned.json", p.id),
            RenameFlags::NOREPLACE,
        )
        .map_err(io_error)?;
        fsync(&self.fd).map_err(io_error)?;
        Ok(true)
    }
}
