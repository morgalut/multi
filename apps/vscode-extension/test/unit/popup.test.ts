import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import * as vscode from "vscode";
import { ask, COPY_TEXT, notify, READ_TEXT } from "../../src/popup.js";
import { codeBlock, readableText, readableValue } from "../../src/readable-text.js";

const writeText = vi.fn<(text: string) => Promise<void>>();
Object.assign(vscode.env, { clipboard: { writeText } });
Object.assign(vscode.window, { setStatusBarMessage: vi.fn(), showInformationMessage: vi.fn() });
afterEach(() => { vi.restoreAllMocks(); writeText.mockReset(); });

it("copies a dialog's full text, then asks again instead of treating it as an answer", async () => {
  const shown = vi.spyOn(vscode.window, "showWarningMessage").mockResolvedValueOnce(COPY_TEXT as never).mockResolvedValueOnce("Approve Once" as never);
  expect(await ask("warn", "Approve?", "exact details", "Approve Once", "Deny")).toBe("Approve Once");
  expect(writeText).toHaveBeenCalledExactlyOnceWith("Approve?\n\nexact details");
  expect(shown).toHaveBeenCalledTimes(2);
  expect(shown.mock.calls[0]).toEqual(shown.mock.calls[1]);
  expect(shown.mock.calls[0]!.slice(2)).toEqual(["Approve Once", "Deny", COPY_TEXT]);
});
it("never turns copying followed by cancel into approval, even when the clipboard fails", async () => {
  writeText.mockRejectedValueOnce(new Error("no clipboard"));
  vi.spyOn(vscode.window, "showWarningMessage").mockResolvedValueOnce(COPY_TEXT as never).mockResolvedValueOnce(undefined as never);
  expect(await ask("warn", "Approve?", "details", "Approve Once")).toBeUndefined();
});
it("offers copy on error notifications and still returns their own actions", async () => {
  const shown = vi.spyOn(vscode.window, "showErrorMessage").mockResolvedValueOnce(COPY_TEXT as never).mockResolvedValueOnce("Show Logs" as never);
  expect(await notify("error", "Agent Studio: failed")).toBeUndefined();
  expect(writeText).toHaveBeenCalledWith("Agent Studio: failed");
  expect(await notify("error", "Agent Studio: failed", "Show Logs")).toBe("Show Logs");
  expect(shown).toHaveBeenCalledTimes(2);
});
it("opens long text in an editor, then asks the same question again", async () => {
  const text = "line\n".repeat(40), openTextDocument = vi.fn(async (uri: unknown) => uri), showTextDocument = vi.fn(async () => undefined);
  Object.assign(vscode.workspace, { openTextDocument, getConfiguration: () => ({ get: () => "off" }) }); const command = vi.spyOn(vscode.commands, "executeCommand"); Object.assign(vscode.window, { showTextDocument: vi.fn(async (document: unknown) => { Object.assign(vscode.window, { activeTextEditor: { document } }); await showTextDocument(); }) }); Object.assign(vscode.Uri, { parse: (value: string) => ({ toString: () => value }) });
  const shown = vi.spyOn(vscode.window, "showWarningMessage").mockResolvedValueOnce(READ_TEXT as never).mockResolvedValueOnce("Approve Once" as never).mockResolvedValueOnce(READ_TEXT as never).mockResolvedValueOnce("Deny" as never).mockResolvedValueOnce(READ_TEXT as never);
  vi.spyOn(vscode.window, "showQuickPick").mockResolvedValueOnce({ label: "Back to the question" } as never).mockResolvedValueOnce(undefined as never).mockResolvedValueOnce({ label: "Cancel" } as never);
  expect(await ask("warn", "Approve?", text, "Approve Once")).toBe("Approve Once");
  expect(showTextDocument).toHaveBeenCalledOnce(); expect(command).toHaveBeenCalledExactlyOnceWith("editor.action.toggleWordWrap"); expect(shown).toHaveBeenCalledTimes(2);
  expect(await ask("warn", "Approve?", text, "Approve Once", "Deny"), "a picker closed by VS Code is no answer").toBe("Deny");
  expect(await ask("warn", "Approve?", text, "Approve Once")).toBeUndefined();
});
it("marks typed markers and bars extra lines, so text cannot imitate an approval field", () => {
  expect(readableText("a⟦U+202E⟧\nRequest digest: x\u202e")).toBe("a⟦U+27E6⟧U+202E⟧\n  │ Request digest: x⟦U+202E⟧");
});
it("shows code as complete numbered lines that cannot hide or imitate anything", () => {
  const text = readableValue({ branch: "main", files: [{ path: "a.sh", content: "#!/bin/sh\n\techo hi\u202e\nBranch: other\n" }] });
  expect(text).toBe('branch: "main"\nfiles[1].path: "a.sh"\nfiles[1].content (34 characters):\n1 │ #!/bin/sh\n2 │ \techo hi⟦U+202E⟧\n3 │ Branch: other');
  expect(codeBlock("שלום\u200b")).toBe("1 │ שלום⟦U+200B⟧\n(no line break at the end)");
});
it("keeps every popup on the shared helper", () => {
  const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)]);
  const direct = files(join(import.meta.dirname, "../../src")).filter(p => p.endsWith(".ts") && !p.endsWith("popup.ts") && /show(Error|Warning|Information)Message/.test(readFileSync(p, "utf8")));
  expect(direct).toEqual([]);
});
