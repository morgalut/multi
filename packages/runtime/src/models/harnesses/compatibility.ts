/** Build capabilities, not a second permission engine/model registry. No launch/config/credential port. */
import { HarnessCompatibility, type HarnessKind, type HarnessReason } from "@agent-studio/contracts";
import { DomainError } from "../../domain/errors.js";
const unavailable: HarnessReason[] = ["HOST_LAUNCH_NOT_IMPLEMENTED", "SCOPED_READS_UNVERIFIED", "TOOL_MEDIATION_UNVERIFIED", "EGRESS_MEDIATION_UNVERIFIED", "CREDENTIAL_ISOLATION_UNVERIFIED"];
export function harnessCompatibility(kind: HarnessKind): HarnessCompatibility {
  switch (kind) {
    case "codex_app_server": return HarnessCompatibility.parse({ kind, productionEnabled: false, referenceProtocol: "codex-cli 0.175.0 / app-server v2", auth: "documented_chatgpt_browser", reasons: ["TOOL_MEDIATION_UNVERIFIED", "CREDENTIAL_ISOLATION_UNVERIFIED"], detail: "The experimental native bridge tests a pinned reference with scoped read-only input and a parent-owned text-only provider relay. Production activation and subscription account isolation remain unapproved; ordinary execve is not fully mediated. Compatibility inspection starts no process or login. Existing direct API providers remain explicit choices." });
    case "acp": return HarnessCompatibility.parse({ kind, productionEnabled: false, referenceProtocol: "ACP v1; assessed 2026-12-10", auth: "agent_defined_unverified", reasons: unavailable, detail: "ACP permission requests are advisory and agent metadata is self-reported. Protocol capabilities do not establish containment. Each binary needs independent native isolation, egress, credential and mediation evidence before execution." });
    case "claude_code": return HarnessCompatibility.parse({ kind, productionEnabled: false, referenceProtocol: "Claude Code integration not offered", auth: "not_offered", reasons: [...unavailable, "SUBSCRIPTION_NOT_AUTHORIZED"], detail: "No Claude subscription login or imported OAuth credentials. The existing direct Anthropic API adapter is available through explicitly configured API credentials; no fallback or billing change is performed here." });
  }
}
/** Deliberately cannot be enabled by an RPC parameter, server capability claim or repo configuration. */
export function assertHarnessLaunch(kind: HarnessKind): never {
  const profile = harnessCompatibility(kind);
  throw new DomainError("UNSUPPORTED_ISOLATION", `External harness disabled: ${profile.kind}; verified native launch/mediation required`);
}
