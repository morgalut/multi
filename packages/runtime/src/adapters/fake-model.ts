import { DomainError } from "../domain/errors.js";
import type { ModelProvider, ModelRequest } from "../ports/index.js";

export interface FakeModelOptions {
  /** Characters per delta (>= 1). Default 8. */
  readonly chunkSize?: number;
  /** Delay before each delta in ms. Default 0 (still yields to the event loop). */
  readonly delayMs?: number;
  /** Test hook: throw PROVIDER_UNAVAILABLE after this many deltas. */
  readonly failAfterChunks?: number;
}

/** Deterministic response text for a request. Exported for tests. */
export function fakeResponse(request: Pick<ModelRequest, "text" | "mode">): string {
  return `[fake ${request.mode}] ${request.text}`;
}

function cancelled(): DomainError {
  return new DomainError("CANCELLED", "model stream cancelled");
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(cancelled());
    const onAbort = () => {
      clearTimeout(t);
      reject(cancelled());
    };
    const t = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/** Offline, deterministic model. No network, no tools, no side effects. */
export class FakeModel implements ModelProvider {
  readonly providerId = "fake";
  readonly modelId = "fake-echo-1";
  private readonly chunkSize: number;
  private readonly delayMs: number;
  private readonly failAfterChunks: number | undefined;

  constructor(opts: FakeModelOptions = {}) {
    this.chunkSize = Math.max(1, Math.floor(opts.chunkSize ?? 8));
    this.delayMs = Math.max(0, opts.delayMs ?? 0);
    this.failAfterChunks = opts.failAfterChunks;
  }

  async *stream(request: ModelRequest, signal: AbortSignal): AsyncIterable<string> {
    const text = fakeResponse(request);
    let emitted = 0;
    for (let i = 0; i < text.length; i += this.chunkSize) {
      await sleep(this.delayMs, signal);
      if (this.failAfterChunks !== undefined && emitted >= this.failAfterChunks) {
        throw new DomainError("PROVIDER_UNAVAILABLE", "fake model failure (test hook)");
      }
      yield text.slice(i, i + this.chunkSize);
      emitted++;
      if (signal.aborted) throw cancelled();
    }
  }
}
