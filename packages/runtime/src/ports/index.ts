import type {
  BillingClass,
  Event,
  EventPayload,
  FinishReason,
  Mode,
  ModelBinding,
  ModelConnection,
  ModelInfo,
  NativeMethods,
  Session,
} from "@agent-studio/contracts";
import type { ReviewRepository } from "../review/ports.js";
import type { McpRepository } from "../mcp/ports.js";
import type { WorkflowRepository } from "../workflow/ports.js";
import type { ReviewerRepository } from "../review/reviewer-ports.js";
import type { OrchestrationRepository } from "../workflow/orchestration/repository.js";
import type { ContextRepository } from "../context/ports.js";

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
  /** Lazy committed events newest first; callers stop at complete-turn and work budgets. */
  backward(sessionId: string): Iterable<Event>;
}

/** One persisted usage record per run (tokens/cost null when unknown; cost never defaulted to 0). */
export interface ModelUsageRecord {
  readonly runId: string;
  readonly sessionId: string;
  readonly connectionId: string;
  readonly modelId: string;
  readonly usedFallback: boolean;
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly costMicroUsd: number | null;
  readonly billing: BillingClass;
  readonly finishReason: FinishReason;
  readonly recordedAt: string;
}

/** Stage 03 model configuration. Holds credential REFERENCES only; no secret is ever stored. */
export interface ModelRepository {
  listConnections(): ModelConnection[];
  getConnection(id: string): ModelConnection | undefined;
  upsertConnection(connection: ModelConnection): void;
  /** Returns false if absent. Throws CONFLICT if still referenced by a session binding. */
  removeConnection(id: string): boolean;
  listModels(connectionId?: string): ModelInfo[];
  getModel(connectionId: string, modelId: string): ModelInfo | undefined;
  /** Replaces the probe cache of one connection. */
  replaceModels(connectionId: string, models: readonly ModelInfo[]): void;
  getBinding(sessionId: string): ModelBinding | undefined;
  setBinding(sessionId: string, binding: ModelBinding, updatedAt: string): void;
  /** Number of session bindings that use this connection as primary or fallback. */
  bindingsUsing(connectionId: string): number;
  recordUsage(record: ModelUsageRecord): void;
  getUsage(runId: string): ModelUsageRecord | undefined;
}

export interface TxContext {
  readonly sessions: SessionRepository;
  readonly events: EventStore;
  readonly models: ModelRepository;
  readonly mcp: McpRepository;
  readonly review: ReviewRepository;
  readonly workflow: WorkflowRepository;
  readonly reviewer: ReviewerRepository;
  readonly orchestration: OrchestrationRepository;
  readonly context: ContextRepository;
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

/**
 * Legacy Stage 01 streaming text model. Since Stage 03 it is only the text engine behind the built-in
 * fake provider adapter (models/adapters/fake.ts); real providers implement ProviderAdapter.
 * Aborting `signal` must end the stream by rejecting with a CANCELLED DomainError.
 */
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
