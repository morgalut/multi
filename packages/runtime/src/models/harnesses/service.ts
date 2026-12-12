/** Read-only build compatibility surface. Existing runtime owns every emitted event. */
import { HarnessKind, HarnessRuntimeMethods, type HarnessRuntimeMethod } from "@agent-studio/contracts";
import type { RuntimeService } from "../../application/runtime-service.js";
import { DomainError } from "../../domain/errors.js";
import { harnessCompatibility } from "./compatibility.js";
export class HarnessService {
  constructor(private readonly runtime: RuntimeService) {}
  async handle(method: string, raw: unknown): Promise<unknown> {
    if (!Object.hasOwn(HarnessRuntimeMethods, method)) throw new DomainError("INVALID_MESSAGE", "unsupported harness operation; production launch is disabled");
    const key = method as HarnessRuntimeMethod, input = HarnessRuntimeMethods[key].params.safeParse(raw);
    if (!input.success) throw new DomainError("INVALID_MESSAGE", "invalid harness assessment parameters");
    const session = this.runtime.getSession(input.data.sessionId);
    if (session.status === "closed") throw new DomainError("POLICY_DENIED", "closed sessions cannot inspect harness compatibility");
    if (key === "harness.list") return { items: HarnessKind.options.map(harnessCompatibility) };
    const { kind } = HarnessRuntimeMethods["harness.inspect"].params.parse(raw), profile = harnessCompatibility(kind);
    this.runtime.recordEvent(session.id, { kind: "harness.compatibility_checked", harness: profile.kind, productionEnabled: false, reasons: profile.reasons, referenceProtocol: profile.referenceProtocol });
    return HarnessRuntimeMethods[key].result.parse(profile);
  }
}
