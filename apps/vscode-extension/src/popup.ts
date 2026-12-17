/** Every Agent Studio popup offers its own visible text for copying; VS Code popups cannot be selected. */
import * as vscode from "vscode";

export const COPY_TEXT = "Copy text";
export const READ_TEXT = "Read in editor";
const SCHEME = "agentstudio-popup";
const documents = new Map<string, string>();
let sequence = 0;

/** Registered once at activation; serves the read-only text of recent dialogs. */
export function registerPopupDocuments(): vscode.Disposable {
  return vscode.Disposable.from(
    vscode.workspace.registerTextDocumentContentProvider(SCHEME, { provideTextDocumentContent: uri => documents.get(uri.toString()) ?? "This popup text is no longer kept. Open the action again." }),
    vscode.workspace.onDidCloseTextDocument(document => { if (document.uri.scheme === SCHEME) documents.delete(document.uri.toString()); }),
    { dispose: () => documents.clear() },
  );
}

/** Shows the whole dialog in a normal editor tab and waits. It offers no approval: the dialog itself still asks. */
async function read(title: string, text: string): Promise<boolean> {
  const uri = vscode.Uri.parse(`${SCHEME}:/Agent Studio text ${++sequence}.txt`);
  // The question box covers the first lines of the editor, so the text starts below it.
  documents.set(uri.toString(), `\n\n\n\n${text}`);
  if (documents.size > 8) documents.delete(documents.keys().next().value!);
  try {
    const document = await vscode.workspace.openTextDocument(uri);
    await vscode.window.showTextDocument(document, { preview: true });
    // Wrap long lines in this one tab; the user's own setting is not changed. The command acts on the focused editor.
    if (vscode.workspace.getConfiguration("editor", document).get("wordWrap") === "off" && vscode.window.activeTextEditor?.document === document) await vscode.commands.executeCommand("editor.action.toggleWordWrap");
  }
  catch { void vscode.window.setStatusBarMessage("Agent Studio: the text could not be opened", 5000); return true; }
  const back = "Back to the question";
  const choice = await vscode.window.showQuickPick([{ label: back, description: "Nothing is approved yet" }, { label: "Cancel" }], { title, placeHolder: "Scroll the text below. Choose Back to the question when you have read it.", ignoreFocusOut: true });
  // VS Code closes this picker when another one opens. Only an explicit Cancel ends the question; anything else asks it again.
  return choice?.label !== "Cancel";
}
const isLong = (detail: string) => detail.length > 600 || detail.split("\n").length > 12;
type Level = "info" | "warn" | "error";

function show(level: Level, message: string, options: vscode.MessageOptions, actions: string[]): Thenable<string | undefined> {
  if (level === "info") return vscode.window.showInformationMessage(message, options, ...actions);
  if (level === "warn") return vscode.window.showWarningMessage(message, options, ...actions);
  return vscode.window.showErrorMessage(message, options, ...actions);
}

/** Copies exactly what the popup showed. Approvals show exact values, so a secret visible there is copied too. */
async function copy(text: string): Promise<void> {
  try {
    await vscode.env.clipboard.writeText(text);
    void vscode.window.setStatusBarMessage("Agent Studio: text copied", 3000);
  } catch { void vscode.window.setStatusBarMessage("Agent Studio: the text could not be copied", 5000); }
}

/** A routine message. It has no button, because VS Code never hides notifications that have one. */
export function inform(message: string): void { void vscode.window.showInformationMessage(message); }

/** A notification worth keeping. Copying closes it; any other action is returned to the caller. */
export async function notify(level: Level, message: string, ...actions: string[]): Promise<string | undefined> {
  const choice = await show(level, message, {}, [...actions, COPY_TEXT]);
  if (choice !== COPY_TEXT) return choice;
  await copy(message);
  return undefined;
}

/** A blocking dialog. Copying or reading is never an answer: the same dialog opens again until the user decides or cancels. */
export async function ask(level: Level, message: string, detail: string, ...actions: string[]): Promise<string | undefined> {
  for (;;) {
    const choice = await show(level, message, { modal: true, detail }, [...actions, ...(isLong(detail) ? [READ_TEXT] : []), COPY_TEXT]);
    if (choice === READ_TEXT) { if (!await read(message, `${message}\n\n${detail}`)) return undefined; continue; }
    if (choice !== COPY_TEXT) return choice;
    await copy(`${message}\n\n${detail}`);
  }
}
