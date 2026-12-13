import type { ProviderKind } from "@agent-studio/contracts";
import { DomainError } from "../domain/errors.js";
import type { ProviderAdapter } from "./types.js";

/** Adapters by provider kind. Built once from an explicit list; duplicates are a wiring bug. */
export class AdapterRegistry {
  private readonly byKind = new Map<ProviderKind, ProviderAdapter>();

  constructor(adapters: readonly ProviderAdapter[]) {
    for (const a of adapters) {
      if (this.byKind.has(a.kind)) throw new DomainError("INTERNAL", `duplicate provider adapter for kind ${a.kind}`);
      this.byKind.set(a.kind, a);
    }
  }

  get(kind: ProviderKind): ProviderAdapter {
    const a = this.byKind.get(kind);
    if (!a) throw new DomainError("CAPABILITY_UNSUPPORTED", `no provider adapter for ${kind} in this build`);
    return a;
  }

  has(kind: ProviderKind): boolean {
    return this.byKind.has(kind);
  }

  kinds(): ProviderKind[] {
    return [...this.byKind.keys()];
  }
}
