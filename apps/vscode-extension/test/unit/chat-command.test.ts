import { afterEach, describe, expect, it, vi } from "vitest";
import * as vscode from "vscode";
import { BUSYBOX, CONTROL_CHARACTER_MESSAGE, SHELL_SYNTAX_MESSAGE, chatCommandPrefill, mapToSandbox, parseChatCommand, routeChatText, tokenizeCommand } from "../../src/chat-command.js";
import { parseCommandArgv } from "../../src/safety-command.js";
import { handleWebviewMessage } from "../../src/webview/provider.js";
import type { AgentStudio } from "../../src/studio.js";

afterEach(() => vi.restoreAllMocks());

describe("chat command detection and tokenizing (no shell)", () => {
  it.each([
    ["run ls", [BUSYBOX, "ls"]],
    ["Run ls -la", [BUSYBOX, "ls", "-la"]],
    ["run ls -la src/", [BUSYBOX, "ls", "-la", "src/"]],
    ["run cat package.json", [BUSYBOX, "cat", "package.json"]],
    ["run head -n 5 README.md", [BUSYBOX, "head", "-n", "5", "README.md"]],
    ["run grep -n 'a and b' file.txt", [BUSYBOX, "grep", "-n", "a and b", "file.txt"]],
    ["run npm test", ["npm", "test"]],
    ["run node test.js", ["node", "test.js"]],
    ["!ls -la src", [BUSYBOX, "ls", "-la", "src"]],
    ["!echo hello world", [BUSYBOX, "echo", "hello", "world"]],
    ["$ printf '%s\\n' hi", [BUSYBOX, "printf", "%s\\n", "hi"]],
    ["run `ls -la`", [BUSYBOX, "ls", "-la"]],
    ['!echo "a b" \'\' "x\\"y"', [BUSYBOX, "echo", "a b", "", 'x"y']],
    ["!echo a\\ b", [BUSYBOX, "echo", "a b"]],
    ["!/bin/ls", [BUSYBOX, "ls"]],
    ["!/usr/bin/wc -l x", [BUSYBOX, "wc", "-l", "x"]],
    ["!busybox printf x", [BUSYBOX, "printf", "x"]],
    ["!/bin/busybox printf x", [BUSYBOX, "printf", "x"]],
    ["!//bin/busybox printf x", [BUSYBOX, "printf", "x"]],
    ["!/usr/bin/busybox printf x", [BUSYBOX, "printf", "x"]],
    ["!./scripts/build.sh", ["./scripts/build.sh"]],
  ])("%j -> argv", (text, argv) => {
    expect(parseChatCommand(text)).toMatchObject({ kind: "command", argv });
  });

  it.each([
    ["!ls | wc -l"], ["!ls > out"], ["!ls < in"], ["!ls; rm x"], ["!ls && pwd"], ["!ls & pwd"],
    ["!echo $(id)"], ["!echo `id`"], ["!echo $HOME"], ['!echo "$HOME"'], ["!echo (x)"], ["$ ls {a,b}"],
  ])("refuses shell syntax in an explicit command %j", (text) => {
    expect(parseChatCommand(text)).toEqual({ kind: "refused", reason: SHELL_SYNTAX_MESSAGE });
  });

  it.each([
    ["!FOO=1 ls", /Environment assignments/],
    ["!ls *.ts", /Wildcards/],
    ["!ls ~", /leading "~"/],
    ["!echo 'open", /Unclosed quote/],
    ["run `ls", /Unclosed code span/],
  ])("refuses %j with a clear message", (text, reason) => {
    const parsed = parseChatCommand(text);
    expect(parsed?.kind).toBe("refused");
    expect(parsed?.kind === "refused" && parsed.reason).toMatch(reason);
  });

  it.each([
    ["!echo 'a\u0000b'"], ["!echo 'a\u0001b'"], ["!echo 'a\tb'"], ["!echo \"a\u001bb\""], ["!echo a\u0007b"], ["!echo a\u007fb"], ["!echo 'a\u007fb'"],
  ])("refuses control characters everywhere, including inside quotes: %j", (text) => {
    expect(parseChatCommand(text)).toEqual({ kind: "refused", reason: CONTROL_CHARACTER_MESSAGE });
  });

  it("tokenizer refuses control characters outside quotes (the guard itself, not the explicit list)", () => {
    expect(() => tokenizeCommand("echo a\u0002b")).toThrow(CONTROL_CHARACTER_MESSAGE);
    expect(() => tokenizeCommand("echo a\u007fb")).toThrow(CONTROL_CHARACTER_MESSAGE);
    expect(() => tokenizeCommand("echo 'a\u0002b'")).toThrow(CONTROL_CHARACTER_MESSAGE);
    expect(() => tokenizeCommand("echo\ta")).toThrow(CONTROL_CHARACTER_MESSAGE);
  });

  // Review regression list: ambiguous or prose text keeps its edit/chat route; argv is never built from prose words.
  it.each([
    ["make the button blue"], ["run through the design with me"], ["running ls"], ["Please run ls"], ["what does $5 buy"], ["run"], ["$ls"],
    ["!"], ["! "], ["$ "],
    ["!important fix the CSS"], ["$ prices in the table"], ["!!! urgent fix login"], ["![screenshot](x.png) fix this"],
    ["run find the bug in parser.ts"], ["run sort the table by name"], ["run date validation on the form"],
    ["run make the header bold"], ["run A/B test on the header"], ["!A/B test"], ["run diff against main and fix"],
    ["run ls and show me the files"], ["run rm -rf build and dist"], ["run rm -rf 'build' and then the cache"], ["run rm -rf build and 'dist'"],
    ["run the tests after fixing X"], ["run ls | wc -l"], ["run rm *.tmp"], ["run `ls -la` and show me"],
    ["Run git status\nthen update the README"], ["!echo a\nrm x"], ["!echo 'a\nb'"], ["!echo 'a\rb'"], ["!ls -la"],
  ])("leaves ordinary or ambiguous text alone: %j", (text) => {
    expect(parseChatCommand(text)).toBeNull();
  });

  it("splits quoted empty arguments and keeps single quotes literal", () => {
    expect(tokenizeCommand(`a '' "" 'x\\y' "p q"`)).toEqual(["a", "", "", "x\\y", "p q"]);
  });

  it("refuses argv beyond the broker contract bounds", () => {
    expect(parseChatCommand(`!echo ${"a ".repeat(70)}`)).toMatchObject({ kind: "refused", reason: expect.stringMatching(/too many/) });
  });
});

describe("sandbox applet mapping", () => {
  it.each(["ls", "cat", "echo", "printf", "pwd", "find", "grep", "head", "tail", "wc", "sort", "uniq", "mkdir", "touch", "cp", "mv", "rm", "sed", "awk"])("maps %s to BusyBox", (name) => {
    expect(mapToSandbox([name, "x"])).toEqual({ argv: [BUSYBOX, name, "x"], notes: [] });
  });

  it("keeps unknown programs and warns that the sandbox only has BusyBox", () => {
    const mapped = mapToSandbox(["npm", "test"]);
    expect(mapped.argv).toEqual(["npm", "test"]);
    expect(mapped.notes.join(" ")).toMatch(/only BusyBox.*exit 69/);
  });

  it("does not remap non-bin paths that merely end in an applet name", () => {
    expect(mapToSandbox(["/work/tools/ls"]).argv).toEqual(["/work/tools/ls"]);
  });

  // UX guidance only: chat does not prefill shells or launchers. The exact-argv approval modal is the security gate.
  it.each([
    ["run sh -c 'ls | wc'"], ["!bash -c id"], ["!/bin/sh"], ["!env ls"], ["!busybox sh -c id"], ["!busybox /bin/sh -c id"],
    ["!//bin/busybox sh -c id"], ["!/bin/../bin/busybox sh -c id"], ["!/usr/bin/busybox sh"], ["!busybox SH"], ["!busybox nice sh -c id"],
  ])("guides %j to the Run Command palette instead of prefilling a shell", (text) => {
    const parsed = parseChatCommand(text);
    expect(parsed?.kind).toBe("refused");
    expect(parsed?.kind === "refused" && parsed.reason).toMatch(/not prefilled from chat/);
  });

  it.each([
    ["!find / -exec sh -c id ';'", [BUSYBOX, "find", "/", "-exec", "sh", "-c", "id", ";"]],
    ["!awk 'BEGIN{system(\"id\")}'", [BUSYBOX, "awk", 'BEGIN{system("id")}']],
    ["!sed -n '1e id' x", [BUSYBOX, "sed", "-n", "1e id", "x"]],
  ])("documented: applets that can start programs are still prefilled; the human approval is the gate (%j)", (text, argv) => {
    expect(parseChatCommand(text)).toMatchObject({ kind: "command", argv });
  });
});

describe("chat routing", () => {
  it.each([
    ["CODE", "run ls", "command"], ["ORCHESTRATOR", "!pwd", "command"], ["CODE", "!ls | wc", "command"],
    ["CODE", "make the header bold", "default"], ["CODE", "!important fix the CSS", "default"], ["CODE", "run ls and show me the files", "default"],
    ["PLAN", "run ls", "default"], ["REVIEWER", "!ls", "default"], [undefined, "!ls", "default"],
  ] as const)("%s %j -> %s", (mode, text, route) => {
    expect(routeChatText(text, mode)).toBe(route);
  });

  function studio(mode: "CODE" | "PLAN") {
    const send = vi.fn(async () => ({ runId: "r" }));
    return { send, value: { session: { mode }, send, log: { log: vi.fn(), redact: (s: string) => s } } as unknown as AgentStudio };
  }

  it.each(["edit", "send"] as const)("a CODE-mode %s message with a command opens the approval flow with chat text only", async (type) => {
    const command = vi.spyOn(vscode.commands, "executeCommand");
    const s = studio("CODE");
    expect(await handleWebviewMessage(s.value, { type, text: "run ls -la" })).toEqual({ accepted: true });
    expect(command).toHaveBeenCalledTimes(1);
    expect(command).toHaveBeenCalledWith("agentStudio.runIsolatedCommand", { chatText: "run ls -la" });
    expect(s.send).not.toHaveBeenCalled();
  });

  it("an explicit command with shell syntax goes to the command flow (which reports the refusal), never to edits", async () => {
    const command = vi.spyOn(vscode.commands, "executeCommand");
    await handleWebviewMessage(studio("CODE").value, { type: "edit", text: "!ls | wc -l" });
    expect(command).toHaveBeenCalledWith("agentStudio.runIsolatedCommand", { chatText: "!ls | wc -l" });
    expect(command).not.toHaveBeenCalledWith("agentStudio.editFiles", expect.anything());
  });

  it.each(["make the header bold", "!important fix the CSS", "run ls and show me the files", "run find the bug in parser.ts", "Run git status\nthen update the README"])("%j still becomes an edit request with its full text", async (text) => {
    const command = vi.spyOn(vscode.commands, "executeCommand");
    await handleWebviewMessage(studio("CODE").value, { type: "edit", text });
    expect(command).toHaveBeenCalledWith("agentStudio.editFiles", text);
    expect(command).not.toHaveBeenCalledWith("agentStudio.runIsolatedCommand", expect.anything());
  });

  it("PLAN-mode chat keeps its model route", async () => {
    const command = vi.spyOn(vscode.commands, "executeCommand");
    const s = studio("PLAN");
    await handleWebviewMessage(s.value, { type: "send", text: "run ls" });
    expect(s.send).toHaveBeenCalledWith("run ls");
    expect(command).not.toHaveBeenCalled();
  });

  it("the webview cannot smuggle an argv", () => {
    return expect(handleWebviewMessage(studio("CODE").value, { type: "edit", text: "!ls", argv: ["/bin/sh", "-c", "id"] })).resolves.toMatchObject({ accepted: false });
  });
});

describe("prefill", () => {
  it("produces an input-box value that the existing JSON argv parser accepts unchanged", () => {
    const prefill = chatCommandPrefill({ chatText: "run ls -la" });
    expect(parseCommandArgv(prefill.value)).toEqual([BUSYBOX, "ls", "-la"]);
    expect(prefill.prompt).toMatch(/Approval of the exact argv is still required/);
  });

  it.each([
    [{ chatText: "!ls | wc" }, new RegExp(SHELL_SYNTAX_MESSAGE)],
    [{ chatText: "make it blue" }, /not a command request/],
    [{ chatText: "!ls", argv: ["/bin/sh"] }, /Unrecognized key/],
    [{ argv: ["/bin/ls"] }, /chatText|Unrecognized/],
    [["/bin/ls"], /expected object/i],
  ])("rejects %j", (raw, error) => {
    expect(() => chatCommandPrefill(raw)).toThrow(error);
  });
});
