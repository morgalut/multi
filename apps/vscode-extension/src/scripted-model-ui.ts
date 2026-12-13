/**
 * Scripted answers for the model connection / model selection prompts, used ONLY by the E2E harness.
 *
 * Gated exactly like scripted-approval.ts: extension.ts constructs this class exclusively when
 * `context.extensionMode === vscode.ExtensionMode.Test`. VS Code sets ExtensionMode.Test only for an
 * extension loaded through `--extensionTestsPath` by a test runner (@vscode/test-electron). An installed
 * VSIX always runs as ExtensionMode.Production and the Extension Development Host as
 * ExtensionMode.Development, so no shipped or interactive build can reach this code path. The object is
 * reachable only through the test API returned from activate(), which is likewise Test-only.
 *
 * This replaces only the human's typing and clicking in quick picks, input boxes and confirmations. The real
 * command flow (model-commands.ts) still runs, including every input validator: a scripted answer that a
 * validator rejects is recorded and the prompt is dismissed, exactly as a human could not submit it.
 * Password answers are never recorded.
 */
import type { InputRequest, ModelUi, PickItem } from "./model-commands.js";

/** A pick answer selects the first selectable item whose label (codicons stripped) equals or starts with it. */
export type ScriptedAnswer = string;

export interface ScriptedPrompt {
  readonly kind: "pick" | "input" | "confirm";
  readonly title: string;
  /** Pick rows as shown (label — description — detail); the input prompt; or the confirmation detail. */
  readonly shown: readonly string[];
  /** Validator message when a scripted input was refused. */
  readonly rejected?: string;
}

const stripIcons = (s: string) => s.replace(/\$\([a-z0-9~-]+\)\s*/g, "");

export class ScriptedModelUi implements ModelUi {
  private queue: ScriptedAnswer[] = [];
  private readonly log: ScriptedPrompt[] = [];
  private readonly notes: string[] = [];

  /** Replaces any unused answers. With the queue empty every prompt is dismissed (fail closed). */
  enqueue(answers: readonly ScriptedAnswer[]): void {
    this.queue = [...answers];
  }

  remaining(): number {
    return this.queue.length;
  }

  prompts(): readonly ScriptedPrompt[] {
    return this.log;
  }

  messages(): readonly string[] {
    return this.notes;
  }

  async pick<T>(items: readonly PickItem<T>[], opts: { title: string; placeHolder: string }): Promise<T | undefined> {
    this.log.push({ kind: "pick", title: opts.title, shown: items.map((i) => (i.separator ? `--- ${i.label}` : [i.label, i.description ?? "", i.detail ?? ""].join(" — "))) });
    const answer = this.queue.shift();
    if (answer === undefined) return undefined;
    const selectable = items.filter((i) => !i.separator);
    const hit = selectable.find((i) => stripIcons(i.label) === answer) ?? selectable.find((i) => stripIcons(i.label).startsWith(answer));
    return hit?.value;
  }

  async input(req: InputRequest): Promise<string | undefined> {
    const answer = this.queue.shift();
    const rejected = answer !== undefined ? req.validate?.(answer) : undefined;
    this.log.push({ kind: "input", title: req.title, shown: [req.password ? `${req.prompt} [password]` : req.prompt], ...(rejected ? { rejected } : {}) });
    if (answer === undefined || rejected) return undefined;
    return answer;
  }

  async confirm(message: string, detail: string, action: string): Promise<boolean> {
    this.log.push({ kind: "confirm", title: message, shown: [detail] });
    return this.queue.shift() === action;
  }

  info(message: string): void {
    this.notes.push(`info: ${message}`);
  }

  warn(message: string): void {
    this.notes.push(`warn: ${message}`);
  }
}
