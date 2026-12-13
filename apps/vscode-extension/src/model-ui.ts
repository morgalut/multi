/**
 * VS Code implementation of the ModelUi port (native quick picks, input boxes and modal confirmations).
 * Messages pass through the log's redaction guard before they are shown.
 */
import * as vscode from "vscode";
import type { InputRequest, ModelUi, PickItem } from "./model-commands.js";

export function vscodeModelUi(redact: (text: string) => string): ModelUi {
  return {
    async pick<T>(items: readonly PickItem<T>[], opts: { title: string; placeHolder: string }): Promise<T | undefined> {
      type Row = vscode.QuickPickItem & { value?: T | undefined };
      const rows: Row[] = items.map((i) =>
        i.separator
          ? { label: i.label, kind: vscode.QuickPickItemKind.Separator }
          : { label: i.label, description: i.description ?? "", detail: i.detail ?? "", value: i.value },
      );
      const pick = await vscode.window.showQuickPick(rows, { title: opts.title, placeHolder: opts.placeHolder, ignoreFocusOut: true, matchOnDescription: true, matchOnDetail: true });
      return pick?.value;
    },
    async input(req: InputRequest): Promise<string | undefined> {
      return vscode.window.showInputBox({
        title: req.title,
        prompt: req.prompt,
        ...(req.value !== undefined ? { value: req.value } : {}),
        ...(req.placeHolder !== undefined ? { placeHolder: req.placeHolder } : {}),
        password: req.password === true,
        ignoreFocusOut: true,
        ...(req.validate ? { validateInput: req.validate } : {}),
      });
    },
    async confirm(message: string, detail: string, action: string): Promise<boolean> {
      return (await vscode.window.showWarningMessage(message, { modal: true, detail }, action)) === action;
    },
    info(message: string): void {
      void vscode.window.showInformationMessage(`Agent Studio: ${redact(message)}`);
    },
    warn(message: string): void {
      void vscode.window.showWarningMessage(`Agent Studio: ${redact(message)}`);
    },
  };
}
