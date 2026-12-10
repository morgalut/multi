/**
 * Typed messages between the sidebar webview and the extension host. Shared by both bundles.
 * The webview is untrusted UI: every inbound webview message is validated here before it reaches a
 * command, and the webview can only request the same operations the commands expose.
 */
import { z } from "zod";
import { ExecutionPolicy, Mode, SessionStatus } from "@agent-studio/contracts";

export const MAX_CHAT_TEXT = 16 * 1024;

export const WebviewToExtension = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("ready") }),
  z.strictObject({ type: z.literal("send"), text: z.string().trim().min(1).max(MAX_CHAT_TEXT) }),
  z.strictObject({ type: z.literal("cancel") }),
  z.strictObject({ type: z.literal("setMode"), mode: Mode }),
  z.strictObject({ type: z.literal("togglePolicy") }),
  z.strictObject({ type: z.literal("restartRuntime") }),
  z.strictObject({ type: z.literal("showLogs") }),
]);
export type WebviewToExtension = z.infer<typeof WebviewToExtension>;

export const RunState = z.enum(["streaming", "finished", "cancelled", "failed"]);
export type RunState = z.infer<typeof RunState>;

const Text = z.string().max(1024 * 1024);

export const TranscriptEntry = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("user"), key: z.string().max(64), text: Text }),
  z.strictObject({
    kind: z.literal("assistant"),
    key: z.string().max(64),
    mode: Mode,
    policyVersion: z.number().int().nonnegative(),
    text: Text,
    state: RunState,
    error: z.string().max(4096).optional(),
  }),
  z.strictObject({ kind: z.literal("notice"), key: z.string().max(64), text: z.string().max(4096) }),
]);
export type TranscriptEntry = z.infer<typeof TranscriptEntry>;

export const RuntimeStatus = z.enum(["starting", "ready", "restricted", "failed", "stopped"]);
export type RuntimeStatus = z.infer<typeof RuntimeStatus>;

export const ViewState = z.strictObject({
  runtime: z.strictObject({ status: RuntimeStatus, message: z.string().max(4096).optional() }),
  modelLabel: z.string().max(128),
  session: z
    .strictObject({ id: z.string().max(64), mode: Mode, policy: ExecutionPolicy, policyVersion: z.number().int().nonnegative(), status: SessionStatus })
    .nullable(),
  transcript: z.array(TranscriptEntry).max(10_000),
  /** The active run, pinned to the mode/policy version it started with. */
  activeRun: z.strictObject({ runId: z.string().max(64), mode: Mode, policyVersion: z.number().int().nonnegative() }).nullable(),
});
export type ViewState = z.infer<typeof ViewState>;

export const ExtensionToWebview = z.discriminatedUnion("type", [z.strictObject({ type: z.literal("state"), state: ViewState })]);
export type ExtensionToWebview = z.infer<typeof ExtensionToWebview>;

/** True when the session's mode/policy changed after the active run started (the run stays pinned). */
export function isRunPinnedToOlderPolicy(state: Pick<ViewState, "session" | "activeRun">): boolean {
  return !!state.activeRun && !!state.session && state.session.policyVersion !== state.activeRun.policyVersion;
}
