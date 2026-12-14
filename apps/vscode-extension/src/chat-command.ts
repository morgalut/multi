/**
 * Deterministic, host-side detection of explicit command requests typed into the chat composer.
 * No model is involved: the rules below are fixed text patterns. The result only PREFILLS the existing
 * isolated-command flow (safety.prepare -> exact argv approval -> isolated execution); it grants nothing.
 * Text is split into argv without a shell. Detection is conservative: anything ambiguous returns null and
 * keeps its normal chat/edit route with the full text, and argv is never built from prose words.
 *
 * The checks here are UX guidance, not a security control or policy engine. The security gate is the
 * existing exact-argv native approval modal plus the native broker's sandbox and network denial.
 */
import { posix } from "node:path";
import { ActionRequestV2, type Mode } from "@agent-studio/contracts";
import { z } from "zod";

export const SHELL_SYNTAX_MESSAGE = "Shell syntax is not supported; one command at a time";
export const CONTROL_CHARACTER_MESSAGE = "Control characters (tabs, newlines, NUL, escape and similar) are not supported in a chat command; use Run Command with a JSON argv instead.";
export const BUSYBOX = "/bin/busybox";

/** BusyBox applets mapped from chat to the sandbox's static BusyBox binary. */
export const BUSYBOX_APPLETS: ReadonlySet<string> = new Set([
  "ls", "cat", "echo", "printf", "pwd", "find", "grep", "head", "tail", "wc", "sort", "uniq", "mkdir", "touch",
  "cp", "mv", "rm", "sed", "awk", "true", "false", "sleep", "basename", "dirname", "cut", "tr", "date", "rmdir", "stat", "du", "diff",
]);
/**
 * UX guidance: chat does not prefill shells or obvious program launchers, so "no shell strings" stays the
 * default experience. This is NOT a security boundary (find -exec, awk system() and others can still start
 * programs); the human's exact-argv approval is. Not exhaustive by design.
 */
const SHELLS_AND_LAUNCHERS: ReadonlySet<string> = new Set([
  "sh", "ash", "bash", "dash", "zsh", "ksh", "fish", "hush", "env", "xargs", "setsid", "unshare", "nohup", "timeout", "chroot", "nc",
  "nice", "time", "flock", "chpst", "run-parts", "start-stop-daemon", "watch",
]);
/** Programs a command request may plausibly name; they are not in the sandbox yet and get a warning. */
const KNOWN_TOOLS: ReadonlySet<string> = new Set(["node", "npm", "npx", "pnpm", "yarn", "deno", "bun", "python", "python3", "pip", "pip3", "pytest", "cargo", "rustc", "go", "make", "git", "tsc", "vitest", "java", "busybox"]);

export type ChatCommand =
  | { readonly kind: "command"; readonly argv: readonly string[]; readonly notes: readonly string[] }
  | { readonly kind: "refused"; readonly reason: string };

class Refusal extends Error {}
interface Token { readonly value: string; readonly quoted: boolean }

function baseName(program: string): string {
  return program.slice(program.lastIndexOf("/") + 1);
}
function isControl(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return code < 0x20 || code === 0x7f;
}
function isExplicitPath(word: string): boolean {
  return word.startsWith("/") || word.startsWith("./") || word.startsWith("../");
}

function tokenize(body: string): Token[] {
  if ([...body].some(isControl)) throw new Refusal(CONTROL_CHARACTER_MESSAGE);
  const tokens: Token[] = [];
  let current = "", inToken = false, quoted = false, quote: "'" | '"' | undefined;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]!;
    if (quote) {
      if (isControl(ch)) throw new Refusal(CONTROL_CHARACTER_MESSAGE);
      if (ch === quote) quote = undefined;
      else if (quote === '"' && (ch === "$" || ch === "`")) throw new Refusal(SHELL_SYNTAX_MESSAGE);
      else if (quote === '"' && ch === "\\" && (body[i + 1] === '"' || body[i + 1] === "\\")) current += body[++i];
      else current += ch;
      continue;
    }
    if (ch === " " || ch === "\t") {
      if (inToken) tokens.push({ value: current, quoted });
      current = ""; inToken = false; quoted = false;
      continue;
    }
    if (isControl(ch)) throw new Refusal(CONTROL_CHARACTER_MESSAGE);
    if ("|&;<>`$(){}".includes(ch)) throw new Refusal(SHELL_SYNTAX_MESSAGE);
    if ("*?[".includes(ch)) throw new Refusal("Wildcards are not expanded; quote the argument to pass it literally.");
    if (!inToken && (ch === "~" || ch === "#")) throw new Refusal(`${SHELL_SYNTAX_MESSAGE} (quote a leading "${ch}" to pass it literally).`);
    inToken = true;
    if (ch === "'" || ch === '"') { quote = ch; quoted = true; continue; }
    if (ch === "\\") {
      const next = body[i + 1];
      if (next === undefined || isControl(next)) throw new Refusal(next === undefined ? SHELL_SYNTAX_MESSAGE : CONTROL_CHARACTER_MESSAGE);
      current += next; i++; quoted = true;
      continue;
    }
    current += ch;
  }
  if (quote) throw new Refusal("Unclosed quote in the command.");
  if (inToken) tokens.push({ value: current, quoted });
  return tokens;
}

/** Quote-aware split without a shell. Single quotes are literal; double quotes allow \" and \\ only. */
export function tokenizeCommand(body: string): string[] {
  return tokenize(body).map(token => token.value);
}

/** Maps bare or /bin-style BusyBox applet names onto the sandbox's static BusyBox binary. */
export function mapToSandbox(argv: readonly string[]): { argv: string[]; notes: string[] } {
  const [raw, ...args] = argv;
  if (raw === undefined || raw === "") throw new Refusal("Enter a command after the prefix.");
  const program = raw.includes("/") ? posix.normalize(raw) : raw;
  const name = baseName(program);
  const direct = !program.includes("/") || /^\/(usr\/)?s?bin\/[^/]+$/.test(program);
  const isBusybox = name === "busybox" && direct;
  const launched = isBusybox ? baseName(args[0] ?? "") : name;
  if (SHELLS_AND_LAUNCHERS.has(launched.toLowerCase())) {
    throw new Refusal(`Shells and program launchers ("${launched}") are not prefilled from chat; use Run Command with an explicit JSON argv if you need one.`);
  }
  if (isBusybox) return { argv: [BUSYBOX, ...args], notes: [] };
  if (direct && BUSYBOX_APPLETS.has(name)) return { argv: [BUSYBOX, name, ...args], notes: [] };
  return {
    argv: [raw, ...args],
    notes: [`The sandbox currently exposes only BusyBox applets at ${BUSYBOX}; "${raw}" is probably unavailable (node, npm and python are not installed yet) and may fail with exit 69.`],
  };
}

const RUN_PREFIX = /^run[ \t]+/i;
const ENV_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

function commandLike(word: string): boolean {
  return isExplicitPath(word) || BUSYBOX_APPLETS.has(word) || KNOWN_TOOLS.has(word) || SHELLS_AND_LAUNCHERS.has(word);
}

/** Plain "run ..." arguments must look like arguments, not prose: options, numbers, paths/files or quoted text. */
function argumentShaped(token: Token): boolean {
  return token.quoted || /^-/.test(token.value) || /^[0-9]+$/.test(token.value) || /[/.]/.test(token.value);
}

/**
 * Returns null when the text is not an unambiguous command request (it keeps its normal chat/edit route).
 * Forms (single line only): "!cmd args", "$ cmd args", "run `cmd args`" as the whole message, and
 * "run cmd args" where every argument is argument-shaped (a known tool may take one bare subcommand).
 * In every form the program must be a known BusyBox applet, a known tool, or an explicit path.
 */
export function parseChatCommand(raw: string): ChatCommand | null {
  const text = raw.trim();
  if (/[\r\n]/.test(text)) return null;
  let body: string, plainRun = false, explicit = false;
  if (text.startsWith("!")) { body = text.slice(1); explicit = true; }
  else if (text.startsWith("$ ")) { body = text.slice(2); explicit = true; }
  else if (RUN_PREFIX.test(text)) {
    const rest = text.replace(RUN_PREFIX, "");
    if (rest.startsWith("`")) {
      const end = rest.indexOf("`", 1);
      if (end < 0) return { kind: "refused", reason: "Unclosed code span in the command." };
      if (rest.slice(end + 1).trim()) return null;
      body = rest.slice(1, end);
    } else { body = rest; plainRun = true; }
  } else return null;
  body = body.trim();
  const first = body.split(/[ \t|&;<>(){}]/, 1)[0] ?? ""; // program word, before any shell operator glued to it
  if (!first) return null;
  if (explicit && ENV_ASSIGNMENT.test(first)) return { kind: "refused", reason: `Environment assignments are not supported. ${SHELL_SYNTAX_MESSAGE}.` };
  if (!commandLike(first)) return null;
  try {
    let tokens: Token[];
    try { tokens = tokenize(body); } catch (error) {
      if (plainRun && error instanceof Refusal) return null; // ambiguous prose such as "run ls | wc -l" stays an edit
      throw error;
    }
    if (plainRun) {
      const args = tokens.slice(1);
      const subcommand = KNOWN_TOOLS.has(first) && args[0] !== undefined && /^[a-z][a-z0-9:-]*$/.test(args[0].value) ? 1 : 0;
      if (!args.slice(subcommand).every(argumentShaped)) return null;
    }
    const mapped = mapToSandbox(tokens.map(token => token.value));
    const checked = ActionRequestV2.shape.argv.safeParse(mapped.argv);
    if (!checked.success) throw new Refusal("The command has too many or too long arguments (at most 64 arguments of 4096 bytes).");
    return { kind: "command", argv: checked.data, notes: mapped.notes };
  } catch (error) {
    if (error instanceof Refusal) return { kind: "refused", reason: error.message };
    throw error;
  }
}

/** Only routes in modes whose command flow exists; PLAN/REVIEWER text keeps its read-only chat route. */
export function routeChatText(text: string, mode: Mode | undefined): "command" | "default" {
  if (mode !== "CODE" && mode !== "ORCHESTRATOR") return "default";
  return parseChatCommand(text) === null ? "default" : "command";
}

/** Strict argument of agentStudio.runIsolatedCommand from chat: only the chat text, never an argv. */
export const ChatCommandPrefillArg = z.strictObject({ chatText: z.string().trim().min(1).max(16 * 1024) });

/** Host-side parse of a chat prefill into the input box value. The human still edits, submits and approves it. */
export function chatCommandPrefill(raw: unknown): { value: string; prompt: string } {
  const { chatText } = ChatCommandPrefillArg.parse(raw);
  const parsed = parseChatCommand(chatText);
  if (!parsed) throw new Error("The chat text is not a command request. Start it with \"run \", \"!\" or \"$ \" followed by a known command or a path.");
  if (parsed.kind === "refused") throw new Error(parsed.reason);
  return {
    value: JSON.stringify(parsed.argv),
    prompt: ["Prefilled from chat: review the argv (JSON array, no shell). Approval of the exact argv is still required next.", ...parsed.notes].join(" "),
  };
}
