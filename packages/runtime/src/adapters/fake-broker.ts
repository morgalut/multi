import { NativeMethods } from "@agent-studio/contracts";
import type { BrokerCapabilities, NativeBroker } from "../ports/index.js";

/**
 * Fake native broker (Stage 01). Reports that strict execution is NOT available, so every
 * execution-dependent feature stays disabled. Exposes no privileged operations.
 */
export class FakeBroker implements NativeBroker {
  async capabilities(): Promise<BrokerCapabilities> {
    return NativeMethods["broker.capabilities"].result.parse({
      fake: true,
      strictExecution: false,
      reason: "Stage 01 fake broker: no isolation or privileged operations available",
    });
  }
}
