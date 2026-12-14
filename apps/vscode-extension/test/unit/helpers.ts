import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { FakeModel, RuntimeService, SqliteUnitOfWork, createWorker, randomIds, systemClock, type WorkerHandle } from "@agent-studio/runtime";
import { FrameDecoder, encodeFrame } from "@agent-studio/contracts";
import { FrameTransport, type CloseReason, type MessageTransport } from "../../src/transport.js";

/** In-memory MessageTransport whose peer side is driven by the test. */
export class FakeTransport implements MessageTransport {
  readonly sent: unknown[] = [];
  private handler: ((m: unknown) => void) | null = null;
  private readonly buffered: unknown[] = [];
  private readonly listeners = new Set<(r: CloseReason) => void>();
  closeReason: CloseReason | null = null;
  onSend: ((m: unknown) => void) | undefined;

  get closed(): boolean {
    return this.closeReason !== null;
  }
  send(message: unknown): void {
    if (this.closeReason) throw new Error("closed");
    this.sent.push(message);
    this.onSend?.(message);
  }
  setHandler(h: ((m: unknown) => void) | null): void {
    this.handler = h;
    while (this.handler && this.buffered.length) this.handler(this.buffered.shift());
  }
  onClose(l: (r: CloseReason) => void): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }
  close(reason: CloseReason): void {
    if (this.closeReason) return;
    this.closeReason = reason;
    for (const l of [...this.listeners]) l(reason);
  }
  /** Deliver a message from the peer. */
  deliver(m: unknown): void {
    if (this.closeReason) return;
    if (this.handler) this.handler(m);
    else this.buffered.push(m);
  }
}

export interface TempDir {
  readonly dir: string;
  readonly db: string;
  cleanup(): void;
}

export function tempDir(): TempDir {
  const dir = mkdtempSync(join(tmpdir(), "agent-studio-ext-"));
  return { dir, db: join(dir, "sessions.db"), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

export interface InProcessRuntime {
  readonly transport: FrameTransport;
  readonly worker: WorkerHandle;
  readonly service: RuntimeService;
  /** The runtime's own DB connection (single owner), for test setup such as closing sessions. */
  readonly uow: SqliteUnitOfWork;
  /** Raw bytes the runtime writes (to inject faults the test writes into `toClient`). */
  readonly toClient: PassThrough;
  shutdown(): Promise<void>;
}

/** The REAL runtime service + protocol server, connected in-process through PassThrough streams. */
export function inProcessRuntime(dbPath: string, opts: { delayMs?: number } = {}): InProcessRuntime {
  const uow = SqliteUnitOfWork.open(dbPath, { clock: systemClock, ids: randomIds });
  const service = new RuntimeService({allowTestModels:true, uow, clock: systemClock, ids: randomIds, model: new FakeModel({ delayMs: opts.delayMs ?? 1 }) });
  service.recover();
  const toWorker = new PassThrough();
  const toClient = new PassThrough();
  const worker = createWorker({ input: toWorker, output: toClient, service });
  const transport = new FrameTransport(toClient, toWorker);
  return {
    transport,
    worker,
    service,
    uow,
    toClient,
    async shutdown() {
      worker.close(0);
      await worker.exited;
      await service.dispose();
      uow.close();
    },
  };
}

export { FrameDecoder, encodeFrame };

export async function waitFor(pred: () => boolean, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 5));
  }
}
