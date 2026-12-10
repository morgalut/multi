import {
  MODE_CAPABILITIES,
  type ErrorCode,
  type EventPayload,
  type ExecutionPolicy,
  type Mode,
  type ModeCapabilities,
  type Session,
} from "@agent-studio/contracts";
import { DomainError } from "./errors.js";

/**
 * Session aggregate (pure). Every command returns the next state plus the event payloads that
 * must be persisted with it in ONE transaction. No I/O, no clock, no id generation here.
 */
export interface Decision {
  readonly session: Session;
  readonly events: readonly EventPayload[];
}

/** A run is pinned to the mode and policy version that were current when it started. */
export interface RunPin {
  readonly runId: string;
  readonly sessionId: string;
  readonly mode: Mode;
  readonly policy: ExecutionPolicy;
  readonly policyVersion: number;
  readonly capabilities: ModeCapabilities;
}

export interface CreateSessionInput {
  readonly id: string;
  readonly workspaceId: string;
  readonly mode: Mode;
  readonly policy: ExecutionPolicy;
  readonly createdAt: string;
}

export function createSession(input: CreateSessionInput): Decision {
  const session: Session = {
    id: input.id,
    workspaceId: input.workspaceId,
    mode: input.mode,
    policy: input.policy,
    policyVersion: 0,
    status: "active",
    createdAt: input.createdAt,
  };
  return { session, events: [{ kind: "session.created", session }] };
}

function assertOpen(s: Session): void {
  if (s.status === "closed") throw new DomainError("INVALID_TRANSITION", `session ${s.id} is closed`);
}

function assertVersion(s: Session, expected: number): void {
  if (s.policyVersion !== expected) {
    throw new DomainError("CONFLICT", `policyVersion is ${s.policyVersion}, expected ${expected}`);
  }
}

/** Changing mode bumps policyVersion. Active runs keep their pinned mode (see RunPin). */
export function setMode(s: Session, mode: Mode, expectedPolicyVersion: number): Decision {
  assertOpen(s);
  assertVersion(s, expectedPolicyVersion);
  if (s.mode === mode) return { session: s, events: [] };
  const next: Session = { ...s, mode, policyVersion: s.policyVersion + 1 };
  return { session: next, events: [{ kind: "session.mode_changed", from: s.mode, to: mode, policyVersion: next.policyVersion }] };
}

/** Changing execution policy bumps policyVersion. Policy never expands mode capabilities. */
export function setPolicy(s: Session, policy: ExecutionPolicy, expectedPolicyVersion: number): Decision {
  assertOpen(s);
  assertVersion(s, expectedPolicyVersion);
  if (s.policy === policy) return { session: s, events: [] };
  const next: Session = { ...s, policy, policyVersion: s.policyVersion + 1 };
  return {
    session: next,
    events: [{ kind: "session.policy_changed", from: s.policy, to: policy, policyVersion: next.policyVersion }],
  };
}

/** Closing is terminal. Not allowed while a run is active (cancel first). */
export function closeSession(s: Session): Decision {
  assertOpen(s);
  if (s.status === "running") throw new DomainError("INVALID_TRANSITION", `session ${s.id} has an active run`);
  const next: Session = { ...s, status: "closed" };
  return { session: next, events: [{ kind: "log", level: "info", message: `session ${s.id} closed` }] };
}

export interface StartRunInput {
  readonly runId: string;
  readonly text: string;
  readonly providerId: string;
  readonly modelId: string;
}

/** One active run per session. The returned pin is immutable for the life of the run. */
export function startRun(s: Session, input: StartRunInput): Decision & { readonly run: RunPin } {
  assertOpen(s);
  if (s.status === "running") throw new DomainError("CONFLICT", `session ${s.id} already has an active run`);
  const run: RunPin = Object.freeze({
    runId: input.runId,
    sessionId: s.id,
    mode: s.mode,
    policy: s.policy,
    policyVersion: s.policyVersion,
    capabilities: MODE_CAPABILITIES[s.mode],
  });
  const next: Session = { ...s, status: "running" };
  return {
    session: next,
    run,
    events: [
      { kind: "chat.user_message", runId: input.runId, text: input.text },
      {
        kind: "model.stream_started",
        runId: input.runId,
        providerId: input.providerId,
        modelId: input.modelId,
        mode: run.mode,
        policyVersion: run.policyVersion,
      },
    ],
  };
}

export type RunOutcome =
  | { readonly kind: "finished"; readonly outputChars: number }
  | { readonly kind: "cancelled" }
  | { readonly kind: "failed"; readonly code: ErrorCode; readonly message: string };

/** Terminates the active run; session returns to `active`. */
export function endRun(s: Session, runId: string, outcome: RunOutcome): Decision {
  if (s.status !== "running") throw new DomainError("INVALID_TRANSITION", `session ${s.id} has no active run`);
  const next: Session = { ...s, status: "active" };
  const payload: EventPayload =
    outcome.kind === "finished"
      ? { kind: "model.stream_finished", runId, outputChars: outcome.outputChars }
      : outcome.kind === "cancelled"
        ? { kind: "model.stream_cancelled", runId }
        : { kind: "model.stream_failed", runId, code: outcome.code, message: outcome.message.slice(0, 16 * 1024) };
  return { session: next, events: [payload] };
}

export function capabilitiesOf(mode: Mode): ModeCapabilities {
  return MODE_CAPABILITIES[mode];
}
