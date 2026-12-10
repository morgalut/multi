import type { Event, EventPayload, Mode, NativeMethods, Session } from "@agent-studio/contracts";

/** Wall clock. Returns a UTC ISO-8601 timestamp without offset (e.g. 2026-12-08T10:00:00.000Z). */
export interface Clock {
  nowIso(): string;
}

/** UUID source. */
export interface IdGenerator {
  uuid(): string;
}

export interface SessionRepository {
  get(id: string): Session | undefined;
  listByWorkspace(workspaceId: string, limit: number): Session[];
  listByStatus(status: Session["status"]): Session[];
  insert(session: Session): void;
  update(session: Session): void;
}

export interface AppendMeta {
  readonly traceId: string;
  readonly parentEventId?: string;
}

export interface EventStore {
  /** Appends inside the current transaction; returns the event with its gap-free per-session seq. */
  append(sessionId: string, payload: EventPayload, meta: AppendMeta): Event;
  /** Committed events with seq > afterSeq, ascending, at most `limit`. */
  replay(sessionId: string, afterSeq: number, limit: number): Event[];
}

export interface TxContext {
  readonly sessions: SessionRepository;
  readonly events: EventStore;
}

/**
 * Transaction boundary. `write` runs fn in ONE exclusive write transaction (all-or-nothing);
 * if fn throws, everything is rolled back. Callers publish notifications only after `write` returns.
 */
export interface UnitOfWork {
  write<T>(fn: (tx: TxContext) => T): T;
  read<T>(fn: (tx: TxContext) => T): T;
  close(): void;
}

export interface ModelRequest {
  readonly text: string;
  /** Pinned mode of the run (never the session's current mode). */
  readonly mode: Mode;
  readonly policyVersion: number;
}

/** Streaming text model. Aborting `signal` must end the stream by rejecting with a CANCELLED DomainError. */
export interface ModelProvider {
  readonly providerId: string;
  readonly modelId: string;
  stream(request: ModelRequest, signal: AbortSignal): AsyncIterable<string>;
}

export type BrokerCapabilities = ReturnType<(typeof NativeMethods)["broker.capabilities"]["result"]["parse"]>;

/** Native safety broker port. Stage 01: capability negotiation only, no privileged operations. */
export interface NativeBroker {
  capabilities(): Promise<BrokerCapabilities>;
}

/** Post-commit event sink. */
export type EventListener = (event: Event) => void;
