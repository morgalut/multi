//! Test evidence is derived from a completed approved broker command and full scratch hashes.
use super::*;
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TestResult {
    pub action_id: String,
    pub state: String,
    pub exit_code: Option<i32>,
    pub request_digest: Option<String>,
}
pub struct TestOutcome {
    pub passed: bool,
    pub exit_code: Option<i32>,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct TestRecord {
    revision_digest: String,
    scratch_digest: String,
    result: TestResult,
}
fn digest(contents: &BTreeMap<String, Content>) -> Result<String, RpcError> {
    let values: BTreeMap<_, _> = contents
        .iter()
        .map(|(path, c)| (path, (hash(&c.bytes), c.executable)))
        .collect();
    Ok(hash(&serde_json::to_vec(&values).map_err(io_error)?))
}
impl PatchStore {
    pub fn scratch_digest(snapshot: &WorkspaceSnapshot) -> Result<String, RpcError> {
        digest(&scan(
            &crate::workspace::open_root(snapshot.root()).map_err(io_error)?,
        )?)
    }
    /// Rehydrate a durable candidate for an explicitly requested verification after broker restart.
    /// Only a fresh private base copy may be replaced; unrelated scratch data is never discarded.
    /// `before_write` (the durable restore intent) runs once, after every check and immediately before
    /// the first private write; its error is returned unchanged and nothing is written.
    pub fn restore_test_candidate(
        &self,
        snapshot: &WorkspaceSnapshot,
        revision: &PatchRevision,
        before_write: impl FnOnce() -> Result<(), RpcError>,
    ) -> Result<bool, RpcError> {
        if self.revision(&revision.id)?.digest()? != revision.digest()? {
            return Err(stale());
        }
        self.latest(revision)?;
        if self.pending()?.is_some() || self.state(&revision.id)? != "review_pending" {
            return Err(conflict());
        }
        let expected = self.expected_scratch_digest(snapshot, revision)?;
        let scratch = crate::workspace::open_root(snapshot.root()).map_err(io_error)?;
        let current = scan(&scratch)?;
        if digest(&current)? == expected {
            return Ok(false);
        }
        let original = crate::workspace::open_root(snapshot.original_root()).map_err(io_error)?;
        if current.len() != snapshot.tracked_paths().len() {
            return Err(stale());
        }
        for path in snapshot.tracked_paths() {
            let base =
                read_file(&original, Path::new(path), 16 * 1024 * 1024)?.ok_or_else(stale)?;
            let actual = current.get(path).ok_or_else(stale)?;
            if actual.bytes != base.bytes
                || actual.executable != base.executable
                || actual.permissions != if base.executable { 0o700 } else { 0o600 }
            {
                return Err(stale());
            }
        }
        // Validate all immutable blobs and parent paths before the first private write.
        let mut changes = Vec::new();
        for file in &revision.files {
            validate_path(&file.path)?;
            existing_parent(&scratch, &file.path)?;
            let leaf = Path::new(&file.path)
                .file_name()
                .ok_or_else(invalid)?
                .to_owned();
            let content = file
                .after_hash
                .as_ref()
                .map(|hash| self.blob(hash))
                .transpose()?;
            changes.push((&file.path, leaf, content, file.after_mode.unwrap_or(0o644)));
        }
        snapshot.verify_original_unchanged().map_err(|_| stale())?;
        before_write()?;
        for (path, leaf, content, mode) in changes {
            let parent = ensure_parent_dirs(&scratch, path, 0o700)?;
            if read_file(&parent, Path::new(&leaf), 16 * 1024 * 1024)?.is_some() {
                unlinkat(&parent, &leaf, AtFlags::empty()).map_err(io_error)?;
            }
            if let Some(bytes) = content {
                create_file(&parent, Path::new(&leaf), &bytes, mode)?;
            }
            fsync(&parent).map_err(io_error)?;
        }
        if Self::scratch_digest(snapshot)? != expected {
            return Err(stale());
        }
        snapshot.verify_original_unchanged().map_err(|_| stale())?;
        Ok(true)
    }
    pub fn expected_scratch_digest(
        &self,
        snapshot: &WorkspaceSnapshot,
        revision: &PatchRevision,
    ) -> Result<String, RpcError> {
        if snapshot.original_root() != self.original
            || snapshot.manifest_digest() != revision.base_manifest_hash
            || snapshot.base_commit() != revision.base_commit
        {
            return Err(stale());
        }
        snapshot.verify_original_unchanged().map_err(|_| stale())?;
        let root = crate::workspace::open_root(&self.original).map_err(io_error)?;
        let mut contents = BTreeMap::new();
        for path in snapshot.tracked_paths() {
            contents.insert(
                path.clone(),
                read_file(&root, Path::new(path), 16 * 1024 * 1024)?.ok_or_else(stale)?,
            );
        }
        for f in &revision.files {
            if let Some(h) = &f.after_hash {
                contents.insert(
                    f.path.clone(),
                    Content {
                        bytes: self.blob(h)?,
                        executable: f.after_executable.unwrap_or(false),
                        permissions: f.after_mode.unwrap_or(0o644),
                    },
                );
            } else {
                contents.remove(&f.path);
            }
        }
        digest(&contents)
    }
    pub fn test_results(&self, revision: &PatchRevision) -> Result<Vec<TestResult>, RpcError> {
        let digest = revision.digest()?;
        let mut results = Vec::new();
        for id in &revision.required_tests {
            let name = format!("test-{id}-{digest}.json");
            match read_file(&self.fd, Path::new(&name), 4096)? {
                None => results.push(TestResult {
                    action_id: id.clone(),
                    state: "pending".into(),
                    exit_code: None,
                    request_digest: None,
                }),
                Some(value) => {
                    let r: TestRecord = serde_json::from_slice(&value.bytes).map_err(io_error)?;
                    if r.revision_digest != digest
                        || r.result.action_id != *id
                        || !["passed", "failed"].contains(&r.result.state.as_str())
                        || r.result.state == "passed" && r.result.exit_code != Some(0)
                        || r.result.request_digest.as_ref().is_none_or(|s| !hex(s, 64))
                        || !hex(&r.scratch_digest, 64)
                    {
                        return Err(conflict());
                    }
                    results.push(r.result);
                }
            }
        }
        Ok(results)
    }
    pub fn require_tests(&self, revision: &PatchRevision) -> Result<(), RpcError> {
        if self
            .test_results(revision)?
            .iter()
            .any(|r| r.state != "passed")
        {
            return Err(RpcError::new(
                ErrorCode::ApprovalRequired,
                "required revision-bound verification has not passed",
            ));
        }
        Ok(())
    }
    pub fn record_test(
        &self,
        snapshot: &WorkspaceSnapshot,
        revision_id: &str,
        action_id: &str,
        started_digest: &str,
        request_digest: &str,
        outcome: TestOutcome,
    ) -> Result<Vec<TestResult>, RpcError> {
        let r = self.revision(revision_id)?;
        if !r.required_tests.contains(&action_id.to_owned())
            || !hex(request_digest, 64)
            || outcome.passed && outcome.exit_code != Some(0)
        {
            return Err(invalid());
        }
        let expected = self.expected_scratch_digest(snapshot, &r)?;
        if started_digest != expected || Self::scratch_digest(snapshot)? != expected {
            return Err(stale());
        }
        let record = TestRecord {
            revision_digest: r.digest()?,
            scratch_digest: expected,
            result: TestResult {
                action_id: action_id.into(),
                state: if outcome.passed { "passed" } else { "failed" }.into(),
                exit_code: outcome.exit_code,
                request_digest: Some(request_digest.into()),
            },
        };
        let name = format!("test-{action_id}-{}.json", r.digest()?);
        let data = serde_json::to_vec(&record).map_err(io_error)?;
        if let Some(old) = read_file(&self.fd, Path::new(&name), 4096)? {
            if old.bytes == data {
                return self.test_results(&r);
            }
            let previous: TestRecord = serde_json::from_slice(&old.bytes).map_err(io_error)?;
            // A passed record is final. A failed one is retained as history and may be followed by
            // another separately approved run of the same exact revision.
            if previous.result.state != "failed" {
                return Err(conflict());
            }
            let kept = format!("failed-{action_id}-{}.json", hash(&old.bytes));
            match renameat_with(
                &self.fd,
                name.as_str(),
                &self.fd,
                kept.as_str(),
                RenameFlags::NOREPLACE,
            ) {
                Ok(()) => (),
                Err(Errno::EXIST) => {
                    unlinkat(&self.fd, name.as_str(), AtFlags::empty()).map_err(io_error)?
                }
                Err(error) => return Err(io_error(error)),
            }
        }
        create_record(&self.fd, &name, &data)?;
        self.test_results(&r)
    }
}
