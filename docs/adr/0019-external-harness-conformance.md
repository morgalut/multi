# ADR0019 — External harness conformance and disabled execution

Status: proposed. Stage10; human gate pending.

The owner accepted Stage09/ADR0018 and authorized Stage10. The repository requires deterministic native containment and mediated tools/egress; upstream protocol permissions and untrusted capability messages cannot establish those guarantees. Stage10 explicitly allows incompatible harnesses to remain disabled.

## Observed capability conflict

Official Codex App Server documentation describes an embedding interface and native browser-based ChatGPT login. The installed reference CLI is0.175.0. Its schema was generated offline; hashes are retained in `fixtures/harnesses/codex-schema-reference.json`. That stable version exposes readOnly/network permission fields but lacks the scoped-read shape described by newer web documentation. The generated external-token login variant is explicitly marked internal-use-only; this product never offers it. No account authentication, token inspection or live provider request was performed.

ACP v1 explicitly leaves sandboxing to its host; agent permissions and self-reported capabilities cannot prove containment. This build has a native broker for existing scoped commands/MCP/patches, but no verified long-lived harness launch bridge with restricted readable roots, complete command/file/tool mediation, provider-only egress and isolated provider-native credential storage. Letting Codex/ACP run directly, enabling broad network access, or exposing existing client credentials would bypass the required boundaries. Stop that launch/authentication path.

## Bounded implementation

- Preserve the existing sole provider/model registry, gateway, policy engine, event store and SQLite writer. No new provider kind, database, cloud fallback or autonomous agent launcher.
- Implement a version-pinned offline conformance adapter: bounded UTF-8 JSONL parsing/encoding, correlated requests, single initialization, explicit timeouts, cancellation/unknown outcome, strict thread/turn/model/context/policy pins, exact complete UTF-8 context-byte SHA256 verification before turn preparation, public-text/item/terminal reconciliation, hidden/unknown-action refusal and request denial. Reasoning bodies are neither retained nor emitted. Terminal evidence is required before completion; no blind replay/retry.
- Account flow support is a pure browser-login state machine, with HTTPS authority checks, matching login IDs, explicit account state/billing and no API-key/external-token import. URLs live only in temporary memory and are absent from summaries. It has no filesystem, HTTP, browser or process capability. It is not wired to a live account.
- Token usage is unknown without a caller-verified cumulative starting baseline; a last-request count is not whole-turn usage. Subscription classification never means zero/known cost. Quota, expiry, unavailable model and protocol errors do not select another provider or billing method.
- Production harness execution stays unconditionally disabled. No RPC parameter, repo instruction, server capability or optional setting can enable it. The compatibility API/UI names the missing checks and distinguishes the tested reference contract from an installed or signed-in account. Context/session logging records inspection metadata only. Older protocol peers get explicit compatibility summaries with unchanged durable identity/sequence.
- Keep existing direct Anthropic API support. Do not add Claude Code subscription login. Current Anthropic published integration conditions are documented separately and are not treated as authorization to expand this product's explicit scope.

## Bounds and verification

Codec:256KiB per frame,1MiB per received chunk,256 frames per chunk,32 nesting levels,8192 parsed nodes, outbound cumulative string/key limit checked before serialization. RPC:8 pending requests,30s maximum configured timeout, no automatic retries. Transcript:1024 events /2MiB observed wire,32 items,64KiB public text. Native/public input limits remain unchanged. These are payload/work limits, not a hard RSS claim.

Verify malicious/fragmented/oversized input, interleaved/duplicate responses, failed initialization writes, scope/model/permission changes, unannounced final actions, hidden events, token refresh denial, source/apply/command/network requests, account expiry/quota/model failures, cancellation/EOF, immutable billing and live/replayed status notices. Test the actual built worker and editor. No live-account success or safe process containment is claimed from fixture success.

## Subsequent experimental implementation — 2026-12-10

The original missing-bridge finding above describes the earlier candidate. The native v2 receipt/profile, scoped context, private text-only relay and prepared-turn coordinator are now implemented and tested against the installed reference. See [native evidence](../reviews/NATIVE-HARNESS-BRIDGE-PLAN.md), [private history decision](0020-private-harness-history.md) and [virtual address decision](0021-harness-virtual-address-envelope.md). The child receives only a synthetic relay token; parent credentials remain in the existing gateway. This is experimental API-backed text inference, not subscription account integration. Ordinary execve/self-execution is not universally mediated, and no broader binary/tool compatibility or production security acceptance follows from the reference test. Public registration and account login remain disabled.

The private adapter retains a32KiB total encoded-frame/write-queue bound. Prepared turns preflight the complete escaped turn/start JSON with conservative identifier framing before creating a relay or requesting approval. The native context and raw turn caps are separate48KiB upper bounds; inputs that exceed the smaller encoded transport envelope fail explicitly without truncation or launch. Cancellation revokes relay authority immediately; public completion requires validated terminal evidence and confirmed cleanup.

## Future enablement

A future reviewed activation must independently assess the implemented broker bridge and exact binary/schema identity, remaining general execution/tool mediation and subscription credential lifecycle, original-source exclusion and opt-in account tests before registering an executable provider route. It cannot be a configuration flag, a sandbox label, protocol callback trust or user Auto mode. Existing exact patch approvals/reviewer gates remain mandatory. Stage11 can evaluate this build honestly with external harnesses marked unavailable.

Rollback: restore the accepted Stage09 source/VSIX. Stage10 adds no database migration or new retained credential/source store; existing feedback/context and event records remain immutable. Older Stage09 workers project no unknown wire kinds themselves, so preserve the Stage10 worker for replay or export metadata before a binary downgrade when a session contains new harness events. A pre-upgrade closed DB backup remains the safe downgrade path.
