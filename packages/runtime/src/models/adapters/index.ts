import type { ProviderAdapter } from "../types.js";
import { createFakeAdapter, type FakeAdapterOptions } from "./fake.js";

/**
 * Adapters shipped in this build. Remote adapters (adapters/remote.ts) are wired in at integration;
 * until then only the offline fake is available and every other kind reports CAPABILITY_UNSUPPORTED.
 */
export function defaultAdapters(fake: FakeAdapterOptions = {}): ProviderAdapter[] {
  return [createFakeAdapter(fake)];
}

export * from "./fake.js";
