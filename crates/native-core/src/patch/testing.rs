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
            if old.bytes != data {
                return Err(conflict());
            }
        } else {
            create_file(&self.fd, Path::new(&name), &data, 0o600)?;
        }
        self.test_results(&r)
    }
}
