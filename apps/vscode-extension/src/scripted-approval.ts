/**
 * Scripted answers for the isolated-command prompts, used ONLY by the E2E harness.
 *
 * extension.ts constructs this class exclusively when `context.extensionMode === vscode.ExtensionMode.Test`.
 * VS Code sets ExtensionMode.Test only for an extension loaded through `--extensionTestsPath` by a test
 * runner (@vscode/test-electron). An installed VSIX always runs as ExtensionMode.Production and the
 * Extension Development Host runs as ExtensionMode.Development, so no shipped or interactive build can
 * reach this code path. The object is reachable only through the test API returned from activate(),
 * which is likewise returned only in ExtensionMode.Test.
 *
 * This replaces only the human's clicks. Everything else still runs: the runtime prepares a real
 * snapshot, the native broker computes and checks the digest, `safety.decide` issues (or withholds)
 * the single-use receipt, and the command runs in the broker's sandbox. The exact approval text the
 * human would see is recorded so tests can assert on the argv and digest.
 */
import type { SafetyRunState } from "@agent-studio/contracts";

export type ScriptedDecision = "approve" | "deny" | "dismiss";

export interface ScriptedIsolatedCommand {
  /** The raw text a human would type into the argv input box (a JSON argv array). */
  readonly argv: string;
  /** The modal answer; "dismiss" is closing the modal without choosing. */
  readonly decision: ScriptedDecision;
}

export class ScriptedApprovals {
  private queued: ScriptedIsolatedCommand | undefined;
  private awaitingDecision: ScriptedDecision | undefined;
  private readonly shown: string[] = [];
  private readonly finished: SafetyRunState[] = [];

  /** Queue the answers for the next isolated-command invocation (replaces any unused answer). */
  enqueue(answer: ScriptedIsolatedCommand): void {
    this.queued = answer;
    this.awaitingDecision = undefined;
  }

  /** Answers the argv input box. With nothing queued it fails closed: the prompt is dismissed. */
  takeArgv(): string | undefined {
    const next = this.queued;
    this.queued = undefined;
    this.awaitingDecision = next?.decision;
    return next?.argv;
  }

  /** Records the exact approval text and answers the modal once. With nothing pending it is dismissed. */
  takeDecision(detail: string): "approve" | "deny" | undefined {
    this.shown.push(detail);
    const decision = this.awaitingDecision;
    this.awaitingDecision = undefined;
    return decision === "approve" || decision === "deny" ? decision : undefined;
  }

  recordResult(result: SafetyRunState): void {
    this.finished.push(result);
  }

  /** Every approval text shown, in order. */
  prompts(): readonly string[] {
    return this.shown;
  }

  /** Every command result surfaced to the user, in order. */
  results(): readonly SafetyRunState[] {
    return this.finished;
  }
}
