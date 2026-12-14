# ADR0026 — scoped direct editing from chat

Status: proposed. Base: review branch `0328fe61fc306c6efc25f28744686d560380f07a`.

The owner requested model-driven file editing and cooperation between Codex and the user-owned Claude Code terminal. Requiring a separate generated planning round and scratch decision for every small edit made this unnecessarily cumbersome.

Protocol14 adds `workflow.edit.prepare`, `workflow.edit.request` and read-only `workflow.edit.get` to the existing workflow owner. An explicit CODE/ORCHESTRATOR edit request chooses 1–8 files and pins scope, model, budget and session. The runtime authors a deterministic single-step plan, durably records its narrowly scoped private-generation/staging grant, and performs one coding round using the existing model gateway and scratch capture. Normal bounded gateway failure handling remains unchanged. No model-generated text grants authority.

The request identifier is idempotent within its session. Reuse with a different canonical payload fails; an unknown response is reconciled read-only rather than resent. Existing task, approval and event stores remain authoritative. There is no new database, policy engine or execution port. Observation has both elapsed-time and iteration bounds. Authored plans allocate no inference deadline timer.

Verification remains required. The original file apply still requires the existing exact revision approval, verified base and successful native test. PLAN/REVIEWER cannot request writes. Unsupported isolation refuses execution. No shell-string execution, cloud fallback, subscription harness activation or automatic source commit is introduced. Claude's report of a proposed optional-test preference is not owner authorization in this thread, so no test waiver is implemented.

The CODE composer defaults to Edit files; Chat remains an explicit text-only choice. The card retains metadata and exact identifiers, while native VS Code diff review supplies immutable content. Verify/Apply/Roll back select that exact revision without reopening the file picker; Review opens the diff explicitly. Unknown outcomes block mutation. Restart/history reconciliation never triggers inference.

Supported editing still requires the existing trusted, local, clean Git base and supported Linux native isolation. A new file needs an existing parent directory. After changes are applied, the owner must manage the next Git baseline; this feature does not silently relax clean-tree capture.

Roll back deployment by using the previous reviewed package and preserving session storage; protocol negotiation disables newer methods on older workers. Runtime original-file rollback remains separately approved. Gate acceptance is reserved for the owner/authorized CI, not either development agent.
