# Commands, original-file creation and Tools dashboard — 0.1.17 to 0.1.19

Status: proposed / agent push demonstrated in 0.1.19.

## 0.1.19 update (supersedes the push limitation below)

- Root cause of the failed agent pushes: Ollama truncated the 4,244-token prompt to 2,050 tokens at its default 4,096 context. The adapter never set `num_ctx`.
- Fix: size `num_ctx` from the request plus its output allowance, 8,192 to 32,768. The regression in `adapters-requests.test.ts` failed before and passes after.
- Installed Production with real qwen3:4b passed 11 checks, including pushing the exact applied `hello.sh` to a real test branch. Both MCP calls had native exact-argument approval. [Evidence](evidence/github-push-v019.json).

### Owner log warnings

Every warning in the owner's retained logs was traced. Earlier versions already fixed the oversized model catalog, Gemini streaming, PNG snapshot, account sign-in and missing-comment cases. 0.1.19 adds:

- Commands are checked in the input box, so a typo no longer fails after submission.
- Ticking files together with Browse/New uses the ticked files.
- Multi-model tasks offer to switch to Orchestrator mode; declining changes nothing.
- Embedding-only Ollama models are no longer offered for chat.
- Review, context and orchestration snapshot refusals state the precise Git or isolation reason.
- "No command has been run" and "context already being prepared" are notices, not failures.
- stderr from a command that exits 0 is not shown as a warning.

Deliberately still warnings: an untrusted workspace, a dirty Git baseline, stale reviews and policy refusals. These are real refusals and were not silenced.

### Review fixes

Eight read-only reviews covered approvals, models, workflow, extension host, native core, warnings, security boundaries and sessions. Fixed, with focused regressions where practical:

- MCP approval shows the exact arguments that will run. Pattern redaction previously hid text that was still dispatched; saved credentials now refuse the call instead.
- Native apply/rollback handles missing parent folders, interrupted stages and file/folder replacement. New project folders use mode 0755.
- A failed check can be run again with a new approval. The failed record is kept and a passed result is final ([ADR 0014](../adr/0014-patch-review-gateway.md)).
- Corrections allow 120 seconds, accept new comments on single-file diffs and keep every commented path in scope. A timeout is reported as a timeout, not a cancellation.
- Local Ollama inference may stay silent for five minutes while loading. Source is sent once per request. Old chat turns are dropped whole when tool definitions need the space.
- Refreshing models no longer invalidates saved plans or aborts running work. Several MCP tool notices no longer disconnect the server.
- Git and isolation are checked before the file-selection model call. Opening a clean file no longer fails an edit.
- Commands and MCP connections release a finished review automatically, and write actions offer a switch to CODE.
- GitHub publishing refuses pushes over about 8 KB before any model call.
- Log redaction runs before serialization. Yellow in the live log is used only for warnings.

Known limits: a new executable file is refused; a multi-model patch cannot be corrected in place; file selection still ignores the saved PLAN.md size; unsaved files and an unusable Git baseline are still reported as warnings. After the first model refresh on this version, a selected Ollama model may need to be selected once more.

## 0.1.17 record

Base: bebbd0725b3999671df3433c1bb60c3c6845fad6. Development copy: /tmp/agentstudio-main-fresh-W1nx3q/repo. Owner checkout preserved.

Normal quoted commands now reuse the existing argv tokenizer; selected-project absolute paths map to /work before exact approval. File Apply retains verification/base/revision checks and opens newly created original files. Filename-only comments request clarification before inference. Empty-edit failures retain actionable task/plan diagnostics.

Tools dashboard reuses existing MCP registry, secrets and native approvals. Includes GitHub preset, disabled editable loopback custom-tool source, and applied-revision publishing proposal. Publishing reads immutable bytes before explicitly closing patch review and connecting MCP; a reviewed clean local Git baseline remains required. No automatic local commit or force push.

Real tests found additional defects: Ollama tags omitted tool capabilities (bounded show discovery added); GitHub x-mcp-header annotations were rejected (narrow bounded annotation support added); its65-character server version exceeded a64-character display contract (display bounded, no authority change). Tool-mode requests ask Ollama to disable hidden thinking within the existing token budget; local templates may still emit thinking. No automatic retry/budget expansion.

Observed evidence:

- Host full checks passed before latest GitHub fixes: /tmp/agent-studio-ci-w0HiyK/evidence.json. Earlier reproducible release gates passed; latest package build exited0, SHA25664594c5cc8111021c457de3f78fe9d27ee1a5382d59ae3123872c3d3e9136e17.
- Installed real qwen3:4b custom MCP call passed9 checks: /tmp/agentstudio-tools-live-8n6dV2/result.json. Native exact argument approval, actual echo result, original files unchanged.
- Real qwen3:4b file correction passed16 checks before a separate publish connection failure: /tmp/agentstudio-binary-live-F4prmz/result.json. Native command verification, cancelled Apply, explicit comment disposition, successful exact Apply, Hello reviewed output and unchanged PNG hashes.
- GitHub schema regression: vitest run test/mcp-schema.test.ts failed before, passed after; /tmp/agentstudio-github-schema-before.log and /tmp/agentstudio-github-schema-after.log.
- Real GitHub account REST check returned200 and morgalut; official MCP handshake returned200. Credentials stayed in memory/SecretStorage; no token in source or evidence.
- AS_GITHUB_LIVE=1 node test/live/tools-dashboard-live.mjs exited0 after two reproduced fixes: installed Production connected to the official authenticated GitHub server and discovered push_files. Seven checks passed. Evidence: /tmp/agentstudio-tools-live-a1gxqk/result.json and github-connected.png. Sanitized portable result: [JSON](evidence/github-v017-auth.json).

Retained failures: sandbox socket restrictions; test-driver focus/validation/CDP timeouts; schema and server-version compatibility failures;4B publish emitted prose/JSON rather than tools, including an output-limit finish;8B file generation timed out. No real branch push has been demonstrated. Actual local bare-Git push fixture also has no passing final result. These are not successful publish tests.

Remaining: final full checks/reproducible release/desktop gates after latest changes; authenticated agent-driven real GitHub branch push and byte verification; candidate installation and Git publication. No fresh browser OAuth flow was tested. Source remains uncommitted. Do not present the entire release as completed.

Security: credentials not exported; unsupported schema constraints still fail closed; annotation does not forward headers or authorize execution; mode, native isolation, exact source Apply and MCP approvals retained. New-directory transactional creation and host Python/Node execution remain unsupported. Rollback: discard/revert only this reviewed development-copy change set; owner files untouched. Next stage: none started.
