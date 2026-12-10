# Agent Studio — implementation design

**Version 1.0 · 8 December 2026 · Engineering specification · Proposed, not implemented**

A review-first, multi-model, open-source coding extension for VS Code. Working product name: Agent Studio. The objective is to replace AI coding tools such as OpenCode, Kilo and Cline inside VS Code, not to replace the editor.

## 0. How to use this specification

This file is the canonical product and architecture contract. `AGENTS.md` contains the common agent operating rules; `CLAUDE.md` imports those rules for Claude Code. `docs/STAGES.md` is the ordered implementation backlog, including acceptance gates and the exact responsibility of each stage. `prompts/claude/` and `prompts/codex/` contain executable instructions for each stage, a read-only audit and a fix cycle. `docs/STATUS.md` is the initial execution ledger. Copy these files into the root of a new Git repository, preserve them in version control, and execute stage 00 first. If adding to an existing project, use the audit prompt first and reconcile the existing architecture; do not blindly scaffold a second implementation.

The agents implement and verify one stage per reviewed change set. They do not silently approve their own changes or claim a stage has passed when tests were not run. The human controls merges and permission escalation. Prompts are instructions for Claude Code and Codex; the resulting extension is not required to use either one as its internal model runtime.

## 1. Product contract

### 1.1 Scope and non-goals

- Native VS Code extension: chat, repository analysis, implementation planning, multi-agent execution, standalone review, inline comments, approvals, model selection, MCP manager and operational timeline.
- Local-first: no mandatory cloud service, central user account, distributed database or telemetry export. Users can configure cloud inference; local-first is not the same as local-only.
- Support local inference, direct model APIs, free-tier model endpoints and officially authorized account integrations. Support means compatible adapters and honest capability detection, not unrestricted universal access.
- Support Linux, Windows and macOS through a capability matrix. First verified environment: desktop VS Code on Linux with a local Git repository. Windows/macOS ship strict execution only after corresponding isolation tests pass. Remote SSH, WSL and dev containers are separate follow-on targets. Browser-based VS Code and multi-root workspaces are deferred initially.
- Do not replace editor, debugger, language servers, SCM UI or integrated terminal. Do not build Tauri, Electron shell, a new editor, Kubernetes or microservices.
- No agent can silently modify the original working tree. The trusted patch gateway is the only extension-owned path for applying an approved revision. External processes and other extensions are outside this guarantee.

### 1.2 Modes and interaction

| Control | Behavior | Allowed result |
|---|---|---|
| PLAN | Read/search/analyze; ask questions; design tasks | Versioned plan and acceptance tests; no source edits |
| CODE | Implement selected plan or task in a scratch workspace | Tested proposed patch; no original edits |
| ORCHESTRATOR | Build task DAG; delegate to specialized models; integrate | Consolidated patch, evidence, task outcomes |
| REVIEWER | Standalone read-only investigation of selection, file, module, diff, branch or repo | Evidence-backed findings, suggested corrections; no original edits |
| Auto / Manual | Orthogonal execution policy for all four modes | Scoped authorization, not expanded mode capabilities |

Mode switching is one click in the sidebar/status bar or via commands and configurable keybindings. Changing mode affects the next action; active runs are pinned to their initial mode/policy version. Offer cancel-and-switch or wait; never silently broaden active authority. Reviewer mode is read-only even in Auto. Proposed edits are allowed only in CODE/ORCHESTRATOR scratch spaces. Manual: every model-requested command and mutating MCP action requires explicit approval. Auto: allow only approved scoped operations; unknown actions ask or deny. Patch approval remains manual by default and for v1. Explicit human edits in VS Code are outside agent authorization. No unattended merge/push in v1.

### 1.3 UI specification

Use native `WebviewViewProvider` for sidebar chat and model selection; native `vscode.diff` for preview URIs, `CommentController` for inline threads, `DiagnosticCollection` for verified findings (separate from compiler diagnostics), tree views for agents and MCP, output channel plus a structured event view, commands and status bar. Prefer native editor features over a duplicated Monaco instance. If comments cannot be attached to both sides of native diffs in the pinned VS Code API, use a focused custom review webview and explicit jump-to-source commands; test this in stage 00.

```
VS CODE — existing editor, Git, debugger and terminal
┌─────────────────────┬─────────────────────────┬──────────────────┐
│ Explorer / SCM      │ Native editor / diff    │ Agent Studio     │
│ project files       │ - old implementation    │ PLAN CODE ORCH   │
│ findings tree       │ + proposed implementation│ REVIEWER         │
│                     │ [line comment thread]   │ Manual | Auto    │
│                     │                         │ Model / task     │
├─────────────────────┴─────────────────────────┴──────────────────┤
│ Agent logs | Tasks | MCP | Approvals | Review findings           │
│ model, agent, action, duration, outcome, cost, evidence           │
└─────────────────────────────────────────────────────────────────┘
```

Approval card shows exact argv, working directory, scope, network permission, timeout, risk, agent/model, policy revision and affected files. Actions: deny, approve once, create a narrowly scoped rule (with preview). Patch card shows base identity, changed paths, additions/deletions, tests, reviewer findings, unresolved comments, revision and checksum; actions: request changes, reject, approve and apply. Never hide binary or unrenderable changes: block them in v1 and explain why. The review findings view supports severity/category/status filters, open evidence, accept/reject, select findings and send to PLAN or CODE. The user can pin a model to a role, change future routing, cancel a run or pause scheduling without losing history.

## 2. Architecture decisions

### 2.1 System boundaries

```
VS Code extension host (TypeScript; trusted product code)
  UI / commands / editor adapters / SecretStorage
              | validated, versioned IPC
              v
  Agent runtime (Node + TypeScript; bundled worker)
  Session + plan + reviewer + DAG + model gateway + MCP client
       | provider broker                 | privileged operation requests
       v                                 v
  authorized cloud / local model      Rust native core (trusted broker)
  or isolated external harness        policy + sandbox + patch + process
       | normalized events                | isolated child processes
       |                                  v
       +----------------------------  scratch workspace / local tools
                         |
                   durable event store / SQLite / blobs
                         |
                optional context / evaluation workers
```

Model completions, MCP content, repository instructions, test output and webviews are untrusted data. The runtime is trusted application code but must not expose general shell/file-write primitives to model-controlled inputs. The Rust broker owns privileged operations, validates structured requests and issues short-lived authorization receipts; child processes do not inherit broker credentials or IPC handles. A native process alone is not a security sandbox. The UI/runtime must not provide alternate execution paths. One storage owner per database; do not have multiple languages independently mutate the same workflow tables. Native journal can use a separate private DB or append-only journal for crash recovery.

### 2.2 Language allocation

| Technology | Responsibility | Decision |
|---|---|---|
| TypeScript + Node | VS Code extension, runtime, async provider/MCP SDKs, DAG, state machines | Mandatory; network I/O dominated |
| React + TypeScript | Rich sidebar, event and finding views | Use only for complex UI; theme via VS Code tokens |
| Rust | Native broker, process tree, OS isolation, safe path handling, patch validation and application | Mandatory; safety-critical native operations |
| Rust / Tree-sitter | Optional high-volume indexing and retrieval hot paths | Start with native VS Code symbols and text search; measure first |
| Python | Offline evaluation, statistical analysis, optional local ML worker | Not a runtime installation prerequisite |
| Go | Remote worker service if multi-user distribution becomes necessary | Deferred; no measured need |
| SQLite + SQL | Local durable state, event indexes, FTS5 | One runtime-owned DB, WAL, migrations |

Use pnpm workspace, Cargo workspace, pinned toolchain/lockfiles and validated JSON RPC over private inherited stdio or OS-local IPC. Runtime and native core negotiate protocol versions at startup. Reject incompatible binaries, cap message size and validate every message. Separate notifications from request/response. Use a private dedicated transport for the core (never the same stdio stream as tool stdout). The webview sends typed messages to extension, never direct shell/credential access. Use a nonce-based CSP; do not inject model-generated HTML. Render sanitized Markdown. Do not require a system Node/Python install for the shipped VSIX if a bundled worker is needed; verify packaging at stage 00 and 12.

### 2.3 Maintainable repository layout

```
apps/vscode-extension/    # activation, commands, adapters, webviews
packages/contracts/       # schemas, event types, protocol versions
packages/runtime/         # domain + application + ports + adapters
  src/session/            # session state and mode policy
  src/models/             # providers, harness, router, accounting
  src/mcp/                # MCP client manager and tool gateway
  src/workflow/           # plan, code, DAG scheduling
  src/review/             # findings, comments, correction workflow
  src/context/            # retrieval, evidence, versioned context
  src/persistence/        # migrations, repositories, event writer
crates/native-core/       # broker IPC, policy, sandbox, filesystem, patches
crates/native-core/tests/ # adversarial and OS integration tests
workers/eval/             # optional Python evaluation harness
fixtures/                 # synthetic repositories and fake servers/providers
protocols/                # JSON schemas and generated/shared fixtures
tests/e2e/                # extension host + workflow integration
docs/                     # design, ADRs, stage ledger, threat model
prompts/                  # Claude / Codex execution templates
scripts/                  # reproducible setup, QA, packaging
```

Keep TypeScript domain logic free of VS Code/SDK/SQLite imports; use ports and infrastructure adapters. Rust starts with modules within one crate, extracting crates only when warranted. No duplicate policy engines: runtime may preview decisions, but core authorization is authoritative for privileged execution; remote MCP and provider calls are enforced by a single broker-owned policy decision/receipt plus trusted dispatch adapters. Agents have no raw network or provider credentials. External harnesses must be contained independently and may be disqualified if their built-in tools cannot be restricted. Do not build two model registries or two event stores.

## 3. Core contracts and persistence

### 3.1 Contract shapes (illustrative schema names, freeze in stage 01)

```
Session { id, workspaceId, mode, policyVersion, status, createdAt }
WorkspaceSnapshot { id, rootId, baseCommit?, manifestHash, fileHashes,
                    includesDirtyAndUntracked, createdAt }
Task { id, sessionId, parentId?, dependencies[], role, readScope[], writeScope[],
       snapshotId, modelBinding, budget, attempt, state }
ModelBinding { providerId, modelId, connectionRef, capabilityVersion,
               billingType, dataPolicyId }
ActionRequest { id, sessionId, taskId, agentId, mode, policyVersion,
                workspaceId, kind, normalizedArgs, scope, risk, expiresAt }
ApprovalReceipt { id, requestDigest, policyVersion, userDecision, expiresAt,
                  singleUse, consumedAt? }
PatchRevision { id, patchId, revision, baseSnapshotId, baseManifestHash,
                patchDigest, targetFileHashes, testRunIds[], state }
ReviewComment { id, patchRevisionId, file, side, range, anchorHash,
                surroundingContext, body, status, supersedes? }
Finding { id, reviewId, snapshotId, category, severity, title, rootCause,
          locations[], evidenceRefs[], reproduction?, suggestedCorrection,
          acceptanceCriteria[], sourceModels[], verification, lifecycle }
Event { id, sessionId, taskId?, agentId?, modelBinding?, seq, traceId,
        parentEventId?, kind, timestamp, durationMs?, usage?, payloadRef? }
```

Use UUIDs, integer sequence/revision numbers, UTC timestamps, canonical hashing (define UTF-8, structured encoding and field order via a shared spec), bounded sizes and runtime schema validation. IDs cannot be used as proof of authorization. Each receipt binds normalized request, workspace, user, policy and exact patch/base digest when applicable. Enforce expiry and atomic single-use consumption. A replayed RPC or task completion must not duplicate mutations. Unknown outcomes remain unknown until reconciled; never blindly retry non-idempotent actions. Use stable error codes: `POLICY_DENIED`, `APPROVAL_REQUIRED`, `STALE_BASE`, `CONFLICT`, `UNSUPPORTED_ISOLATION`, `BUDGET_EXCEEDED`, `UNKNOWN_OUTCOME`, `PROVIDER_UNAVAILABLE`, `CANCELLED`.

### 3.2 Lifecycle state machines

```
Task: queued -> ready -> running -> verifying -> succeeded
                       |-> waiting_approval -> ready
                       |-> failed / cancelled / blocked
Plan: draft -> reviewed -> approved -> superseded
Patch: draft -> testing -> review_pending -> changes_requested -> new revision
                       review_pending -> approved -> applying -> applied
                       any pre-apply state -> rejected / stale
                       applying -> recovery_required (if interrupted)
Finding verification: unverified -> supported / reproduced / disputed / false_positive
Finding lifecycle: open -> accepted / rejected -> fixing -> resolved / reopened
Comment: open -> addressed -> resolved; ambiguous remap -> outdated (blocking)
```

Task success is not patch approval. A new revision cannot inherit old approval. Model-generated claims cannot mark human comments resolved. Every transition validates current state and expected revision. Persist workflow changes and their event in a single SQLite transaction; publish UI notifications only after commit. Reconstruct state on restart. Use bounded retry for transient reads; persist idempotency keys for writes. Never automatically replay pending commands or patch application after a crash.

### 3.3 Storage design

SQLite runtime tables: workspaces, snapshots, sessions, plans, tasks, task_edges, model_connections (credential reference only), policies, approvals_index, patches, patch_revisions, review_comments, reviews, findings, evidence, model_usage, events, artifacts, schema_migrations. Index events by (session_id, seq), tasks by state/session, findings by snapshot/review, unique patch revision numbers, and evidence content hashes within scope. FK constraints, WAL, explicit transaction boundaries, migration tests, configurable retention. Native broker owns receipts and apply journal; runtime mirrors outcomes via events, not direct mutation of native state. Artifact blobs store large redacted tool outputs, patch text and snapshots outside DB with integrity hashes, quotas, atomic writes and garbage collection for unreferenced blobs. Credentials live in SecretStorage or provider-native approved credential storage, never SQLite or project configuration. Log metadata by default; source/terminal payload retention is opt-in and scoped; redact before persistence. Never export telemetry by default. Deletion clears retained blobs and references under documented retention semantics.

## 4. Trusted execution, isolation and patching

### 4.1 Threat model and permission evaluation

Threats: prompt injection from code/MCP, path traversal and symlink races, malicious test scripts, agent spawning subprocesses, network exfiltration, environment leakage, tool schema drift, malicious repo settings/hooks, stale approvals, concurrent manual edits, crash mid-apply, compromised third-party MCP/harness and unsaved editor buffers. Trust assumptions: host OS/user and installed product code are trusted; arbitrary malicious extensions or processes running as the user are outside the product guarantee. A Git worktree, chmod, a denylist or a child process is not a sandbox.

Decision order: enforce workspace trust and platform capabilities -> check immutable mode limits -> check canonical scope/credentials/data classification -> deny prohibited operations -> evaluate specific rules -> ask when necessary -> issue bound receipt -> revalidate just before execution. Manual overrides auto allow for commands. Deny wins, unknown effects fail closed. Never treat tool descriptions or model-provided risk labels as authoritative. Read-only MCP claims must come from an audited user policy, not metadata alone. Strict modes cannot be relaxed by automation. Reject shell strings in v1; support argv-based execution only, with explicit executable, args, cwd, environment allowlist, network scope and deadline. No arbitrary agent terminal API.

### 4.2 OS isolation

Rust selects a supported sandbox adapter (Linux namespace/container-based isolation with read-only original paths or no mount, restricted scratch mounts, minimal env, network denied by default, process-tree cancellation; validate on actual hosts). Investigate Windows restricted process/ACL/container options and macOS supported isolation approaches separately. If effective restrictions cannot be enforced, strict execution is unavailable; still allow read-only analysis and patch previews. Never silently fall back to unrestricted execution. No host credentials, home directory, Docker socket, SSH agent or Git config mounted in sandbox by default. Cap CPU, memory, output bytes, file sizes, child process count and wall time where supported. Kill process tree on cancel; report unknown external side effects when cancellation cannot retract them. Stage 02 must ship negative tests against escape attempts, not just mocked policy tests.

### 4.3 Workspace and patch algorithm

1. Require trusted local Git workspace; enumerate root and Git identity, current dirty/untracked state and open document versions. First release blocks execution/apply on dirty or unsaved source unless snapshot support is implemented and verified; never discard user edits. Later support byte-exact snapshots with explicitly included dirty/untracked files. Exclude secrets and ignored data by policy; show omissions.
2. Create isolated scratch copy from approved snapshot. Avoid mounting original or shared writable Git metadata into untrusted processes. Worktree is an optional optimization only if protected; independent copy is simpler for strict v1. Pin base and manifest. Use separate scratch directories for parallel write agents.
3. Agent edits scratch via structured patch tool or restricted harness. Capture complete diff, file operations and content hashes. Reject paths escaping root, symlinks, special files, binary changes, case collisions, unsupported rename modes and unexpected generated files. Confirm full scope; never trust just a model-authored diff.
4. Run approved verification in sandbox. Store tests against exact patch revision. Present native diff/virtual documents and line comments. Request changes creates a new immutable revision; prior comments retained and remapped with anchors. Approval binds patch digest, base manifest and target hashes.
5. Before apply, acquire per-workspace broker lock, recheck receipt, file identity/hashes and editor dirty state; perform dry-run validation and stage backup/prepared contents. Avoid unsafe path resolution; use handle-based safe operations where possible. Write durable journal with each operation and fsync policy. Apply only approved changes using per-file atomic replacement. Multi-file filesystem operations are not inherently atomic: recover or roll back from journal, surface partial states, never claim all-or-nothing across power loss without verification. Concurrent external writes cannot be universally prevented; detect drift, abort on conflict and never overwrite unexpected bytes during rollback. If rollback unsafe, require manual recovery with backups. Mark committed only after verifying target hashes. Keep receipt replay idempotent and report outcome.
6. Refresh VS Code views; never save stale in-memory buffers over changes. Return final diff and checkpoint. No `git reset --hard`, force push or automatic cleanup of user files. Retain backups until explicit retention rules apply.

## 5. Model gateway and account compatibility

Separate `ModelProvider` (direct inference, structured streaming/tool calls) from `AgentHarness` (external coding agent protocol with independent internal tools). Normalize `textDelta`, `toolRequest`, `usage`, `error`, `finish`, `approvalRequest`, `fileChange` and cancellation events. A direct provider cannot execute tools itself; an external harness must enforce equivalent isolation and expose necessary approval/events or remain unavailable in strict mode. Prefer app-server/ACP documented integrations, not screen scraping.

| Connection | v1 or later | Authentication / constraints |
|---|---|---|
| Fake provider | v1 mandatory | Deterministic replay; no network |
| OpenAI-compatible endpoints | v1 | API key or configured local no-auth endpoint; capability probe |
| Ollama / local model | v1 | Explicit localhost or authorized remote endpoint; local privacy policy |
| Anthropic, Gemini, OpenRouter | v1 adapters after gateway | Official SDK/API keys; provider-specific capabilities and usage |
| Free API models | Optional | Dynamic catalog, quotas and eligibility; free does not guarantee availability |
| Codex / ChatGPT subscription | Later integration | Documented Sign in with ChatGPT/App Server, plan/terms and quota checks; never steal tokens |
| Claude Pro/Max subscription | Not a third-party login feature by default | Anthropic restricts third-party use; API key or approved cloud provider unless explicitly authorized |
| Other PRO plans | Conditional | Only documented permitted integrations; otherwise clearly unsupported |

A developer using Claude Code or Codex to BUILD this project is distinct from using their subscriptions inside the finished extension. Never silently swap subscription billing to paid API or local-only routing to cloud. Store billing class (`subscription`, `metered`, `free_quota`, `local`, `unknown`) and usage availability; report unknown token/cost values honestly. Probe structured outputs/tool calling, context limits, cancellation and streaming; disable unsupported capabilities or use validated text-only PLAN/REVIEWER outputs. Never assume a model listing implies tool support. Use explicit endpoint allowlists, TLS for remote, no credential forwarding to alternate hosts, redacted diagnostics, bounded retry with backoff and jitter for safe inference failures. Treat provider output as untrusted and enforce validation outside the model.

## 6. Efficient multi-model execution

### 6.1 Routing and scheduler

Use a deterministic task DAG. Planner outputs structured tasks with dependency IDs, read/write scopes, required capabilities, budget and acceptance tests. Validate acyclicity, IDs, scope overlaps, limits and user-approved plan version before scheduling. Ready tasks are those whose dependencies succeeded; failed prerequisites block dependents. Stable priority then task ID ordering provides reproducibility. Schedule independent read tasks or disjoint write tasks in parallel; use conflict groups or sequential execution for overlapping writes. Every write agent receives a separate scratch workspace based on immutable input revision. Integration is deterministic patch merge followed by tests; conflicts go to a dedicated reconciliation task, not last-writer-wins.

Hard filter candidate models by user pin, data egress policy, credentials, tool capability, context size, rate limits, quota and remaining budget. Score eligible models using normalized empirical quality, latency, cost and reliability per task category. Cold-start uses explicit user defaults and conservative heuristics. Example score: Q*0.55 + reliability*0.20 - cost*0.15 - latency*0.10 (normalized [0,1], fixed tie breaker); not a benchmark result. Maintain versioned routing observations from verified outcomes; never equate self-reported confidence to correctness. A judge may differ by provider or family where supported, but independent evidence is more important than model count.

```
plan -> validate DAG -> reserve budgets -> dispatch ready tasks
  -> collect normalized results -> integrate disjoint patches
  -> deterministic tests -> independent review -> human gate
```

Initial defaults: max 3 concurrent agents, max 12 tasks per run, depth 3, 2 retries for safe transient failures, 3 correction rounds, configurable token/cost/time limits. Reserve estimated spend atomically before dispatch, reconcile actual usage afterward; unknown cost must follow explicit policy, not count as zero. Provider-side billing can exceed estimates; enforce input/output bounds and stop new calls when exhausted. Per-provider request/token limits, shared GPU semaphore for local inference, backpressure, priority and cancellation propagate to child operations. Do not hold workspace locks while waiting for a model. Pause scheduling while user approval pending only for dependent tasks, not unrelated ready tasks. Cancel stops new work and records what actually terminated.

### 6.2 Strategy selection

| Strategy | Use when | Avoid when |
|---|---|---|
| Single model | Small bounded task | Complex independent investigations |
| Sequential plan/code/review | Outputs depend on previous stage | Unnecessary plan for trivial requests |
| Parallel specialists | Disjoint implementation or independent reviews | Shared write paths without reconciliation |
| Escalation | Cheap model fails validation or hard task detected | Repeated retries without new evidence |
| Independent comparison | High risk or disputed finding | Routine low-risk edits |

Use shared immutable evidence, task-specific context packs, cached authorized read results, provider prompt caching when available, and local summarization only when justified. Cache is scoped to workspace, permission, model and version. Avoid sending full repo to every agent. Never share hidden chain-of-thought; record observable actions and any provider-exposed summaries. Evaluate quality, wall time, cost, peak RAM/VRAM, false positives, corrections and redundant calls versus single-model baseline. Multi-model is enabled by policy only where it improves measured outcomes; parallel calls may reduce latency while increasing total cost.

## 7. MCP host and tool gateway

Use the official pinned TypeScript MCP SDK. Manage one connection per server/config/auth scope; negotiate capabilities, discover tools/resources/prompts, support STDIO and Streamable HTTP, OAuth via documented mechanisms, reconnect safely and cancel/time out operations. Local server launch must go through native sandbox and explicit user approval with argv/environment/mount scope; no automatic execution of workspace-provided MCP config. Remote URLs need explicit allowlist, TLS and protection against unsafe redirects/SSRF; localhost requires explicit authorization. Do not pass provider credentials to MCP. Server tools receive unique namespaced IDs and schema version hashes; schema changes invalidate approvals.

Tool flow: normalize request -> validate against discovered input schema -> classify tool scope from trusted policy -> authorize bound call -> dispatch -> validate/redact/limit result -> store evidence/event -> deliver result. Tool results cannot instruct the system to change permissions. Unknown or mutating calls default to ask; reject if effects incompatible with PLAN/REVIEWER. Remote side effects cannot be sandboxed locally, so only trusted/authorized tools are available; strict read-only mode blocks unknown effects. Cache only verified read operations keyed by server identity, auth scope, schema, args, freshness/version. Never retry writes without explicit idempotency; surface unknown outcomes. Resource subscriptions, roots, sampling, elicitation and server-initiated actions are optional capabilities; deny by default unless separately implemented and authorized. Provide import preview for existing MCP configs without executing them. Export no secrets. Log connection, schema discovery, approval, invocation, latency, result reference and error.

## 8. Reviewer and correction engine

### 8.1 Two distinct workflows

- Standalone REVIEWER: analyze existing code, branches, selected files or proposed patches without source writes. Produce findings that can be accepted, rejected, disputed or sent to PLAN/CODE. Not every finding needs a fix.
- Patch gate: required before extension applies AI changes. Human reviews proposed revisions and inline comments; standalone review findings and AI assessments are supporting evidence, not substitutes for approval.

Review pipeline: capture immutable snapshot and scope -> inspect diff, symbols, dependencies and existing tests -> deterministic analyzers first (LSP, compiler, linter, static analysis; commands still authorized) -> parallel specialists only as warranted -> deduplicate by category/location/root cause -> verify citations, reproduction or counterexample -> prioritize -> present actionable report. Severity is impact/likelihood, separate from evidence confidence; avoid inflated findings. Distinguish pre-existing defects from regressions introduced by a patch. An unverified candidate cannot be reported as proven. Report scope gaps and skipped tests. Treat stale evidence as invalid for current code. Reviewers should not infer project-specific standards without reading them.

Finding contract in section 3: include actual file/range and snapshot hash, code evidence, trigger, impact, root cause, reproduction/test, concrete correction and acceptance criterion. Evidence validator checks file/range/content hash; semantic claim needs independent assessment or reproducible test. Fingerprint findings for dedup without merging distinct roots. Store user disposition and re-review against new revisions. Promote only accepted verified insights to project memory, scoped by version; never promote arbitrary repo/MCP instructions to trusted policy.

### 8.2 Inline comment correction loop

Use virtual preview URIs containing snapshot and patch revision IDs. Anchor each comment to old/new side, range, content hash and surrounding context. On request changes, construct feedback packet with selected findings, comment IDs, actual code excerpts, expected behavior, acceptance criteria and constraints. Model returns new revision plus comment-ID mapping, status and evidence of correction. Remap via diff/context matching; mark ambiguous anchors outdated and require human resolution. No automatic comment deletion or model self-resolution. Tests rerun on changed revision; old approvals invalid. Approval blocked by unresolved blocking comments, stale base, failed mandatory tests or invalid patch. Human may explicitly waive non-security findings with reason under policy; cannot waive native integrity/sandbox constraints.

## 9. Context and observability

Start with bounded file search, Git diff, VS Code symbol APIs and SQLite FTS5. Context assembler selects required instructions, accepted plan, relevant code, dependency edges, test evidence and comments by scope and content hash. Respect provider context capacity minus output reserve; deterministic ranking and stable tie break; fail with explicit overflow if mandatory content cannot fit. Invalidate stale items on file/snapshot/model changes. Optional Nutcracker adapter via port (versioned immutable items, provenance, authorized handoffs) rather than mandatory dependency. Add dense retrieval only after ablation shows improvement. Python optional for local embedding/reranking experiments. No unapproved cross-workspace or cross-provider sharing; apply explicit data classification and egress checks before provider dispatch.

Operational timeline: session/task/agent/model IDs, provider/billing, action type, command/tool summary, parent correlation, start/end, duration, approval decision, exit/status, usage/cost where available, redacted payload ref and evidence. Use bounded stdout streams with backpressure; maintain ordering by durable per-session sequence and stable event IDs; replay on reconnect, avoid duplicate rows. Distinguish requested vs executed, cancelled vs unknown outcome, model estimate vs measured. Filters by session/model/agent/task/type/status. Export redacted JSONL explicitly; never promise private model reasoning. OpenTelemetry optional local tracing, no default external export. Retention and per-project data deletion supported.

## 10. Verification and release criteria

- Unit: state machines, canonical digests, approval policy, model capability filters, DAG scheduling, budget reservation, comment remapping, finding dedup, event redaction, context bounds.
- Contract: TS/Rust shared JSON fixtures, protocol version mismatch, fake model and fake MCP STDIO/HTTP, provider streaming/cancellation and harness capability conformance.
- Security: prompt injection cannot broaden authority; symlink/path/case escape; untrusted workspace; malicious test subprocess; denied network; credential leakage; approval replay/expiry; stale base; dirty editors; unknown MCP effects; local-only fallback; crash between file replacements. Test on actual supported OS. Fail closed when platform capabilities absent.
- Integration: real Git fixture; proposed changes only in scratch; line comments trigger revisions; changed patch invalidates approval; independent tasks merge; conflicting edits stop; session restart; cancel process tree; MCP mock auth/timeout; no duplicate writes.
- VS Code E2E: activate packaged extension, mode switches, native diff, inline comment or tested fallback, permission card, model switch, log filters, apply approved patch, reload state. Use `@vscode/test-electron` (or current official test runner) and platform CI; Webview tests for rendering and message validation.
- Benchmarks: curated synthetic repos and held-out tasks; paired runs by model/config/snapshot, fixed budget and seed where supported, report variance, success definition and coverage. Compare single, sequential, parallel, adaptive, context cache, local-only; measure completed task quality, precision/recall of reviewer, false positives, comment resolution, tokens/cost, p50/p95, CPU/RAM/VRAM, calls avoided, regression count. Never invent results.

Proposed gates (not measured): zero unauthorized writes/commands in supported security suite; zero stale approval accepts or silently lost comments; all mandatory tests green; p95 mode switch and event display under 100 ms on declared test hardware (measure, refine); task budget enforced for dispatch; graceful restart/cancel. Define benchmark baselines before setting quality uplift targets. Strict execution ships only where negative isolation tests pass. Release notes state OS/model limitations, security boundaries, installation and recovery paths.

## 11. Stage sequence and reference correction fixture

See `docs/STAGES.md` for the mandatory stage order, outputs, tests, prompts and exit criteria. Stage 00 validates risk assumptions before scaffolding; stages 01–06 build a complete safe single-model vertical slice; stages 07–09 add standalone reviewer, orchestration and optimization; stages 10–12 add approved external adapters, evaluation and release. Stage IDs are stable. Never skip a gate to implement a later stage.

The prior illustrative findings R-001 through R-004 are not defects in this new product. They form a synthetic review/correction fixture (see `docs/CORRECTIONS.md`) to demonstrate a verified correction lifecycle. Reproduce them only in test fixtures, not intentionally in production code.

## 12. Official reference register

Checked 8 December 2026; links are verification starting points, not frozen dependency versions. At stage 00, record exact package/API versions, source license and access restrictions in ADRs; recheck before release.

- VS Code API: https://code.visualstudio.com/api/references/vscode-api ; extension host: https://code.visualstudio.com/api/advanced-topics/extension-host ; remote: https://code.visualstudio.com/api/advanced-topics/remote-extensions ; trust: https://code.visualstudio.com/docs/editing/workspaces/workspace-trust
- MCP: https://github.com/modelcontextprotocol/typescript-sdk ; https://ts.sdk.modelcontextprotocol.io/client.html ; select a stable supported major, do not mix SDK versions.
- OpenCode MCP: https://opencode.ai/docs/mcp-servers ; Kilo MCP: https://kilo.ai/docs/automate/mcp/using-in-kilo-code (reference behavior, not a dependency).
- Codex App Server: https://learn.chatgpt.com/docs/app-server ; authentication: https://learn.chatgpt.com/docs/auth?surface=cli ; use current officially permitted integration, not private session tokens.
- Anthropic legal/compliance: https://code.claude.com/docs/en/legal-and-compliance ; authentication: https://platform.claude.com/docs/en/manage-claude/authentication ; third-party product authentication via API key or supported cloud provider unless authorized.
- Proposed project license: Apache-2.0 or MIT; choose and record at stage 00 after reviewing dependency and distribution obligations. Do not copy upstream code without license review.
