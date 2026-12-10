import { NativeSafetyConnection } from "../adapters/native-safety.js";
import { DomainError } from "../domain/errors.js";
import type { RuntimeService } from "../application/runtime-service.js";
import { SafetyRuntimeMethods, SafetyRunState, type Session, type SafetyRuntimeMethod, type NativeSafetyConfig } from "@agent-studio/contracts";

/** One authoritative native connection for the workspace. No model provider receives this port. */
export class SafetyService {
  private current: { pin: Session; native: NativeSafetyConnection } | undefined;
  private preparing = false;
  private generation = 0;
  private disposed = false;
  constructor(private readonly sessions: RuntimeService, private readonly config?: NativeSafetyConfig) {}

  async handle(method: string, params: unknown): Promise<unknown> {
    if (this.disposed) throw new DomainError("UNSUPPORTED_ISOLATION", "native safety service is stopped");
    if (!Object.hasOwn(SafetyRuntimeMethods, method)) throw new DomainError("INVALID_MESSAGE", "unknown safety method");
    const key = method as SafetyRuntimeMethod;
    const spec = SafetyRuntimeMethods[key];
    const checked = spec.params.safeParse(params);
    if (!checked.success) throw new DomainError("INVALID_MESSAGE", "invalid safety request");
    const p = checked.data;
    const session = this.sessions.getSession(p.sessionId);
    let result: unknown;
    if (key === "safety.prepare") {
      if (!this.config) throw new DomainError("UNSUPPORTED_ISOLATION", "native execution is unavailable for this workspace or build");
      if (this.preparing) throw new DomainError("CONFLICT", "a snapshot is already being prepared");
      if (session.mode === "PLAN" || session.mode === "REVIEWER" || session.status !== "active") throw new DomainError("POLICY_DENIED", "switch to CODE or ORCHESTRATOR before preparing a command");
      this.preparing = true;
      const generation = this.generation;
      const previous = this.current;
      try {
        // Claim the preparation lease before polling the previous worker. Otherwise a second
        // prepare can enter while that await is pending and replace the pinned approval scope.
        if (this.current) {
          const state = SafetyRunState.parse(await this.current.native.request("process.poll", {}));
          if (state.state === "running") throw new DomainError("CONFLICT", "cancel or wait for the current isolated command");
          this.current.native.close();
          this.current = undefined;
        }
        const native = await NativeSafetyConnection.open(this.config, session);
        if (this.disposed || generation !== this.generation) {
          native.close();
          throw new DomainError("CANCELLED", "runtime stopped while preparing the isolated workspace");
        }
        this.current = { pin: session, native };
        result = await native.request("snapshot.create", {});
      } catch (e) {
        // A running-command conflict must preserve its live worker and cancellation route.
        // Clear only a connection created/replaced during this prepare attempt.
        if (this.current !== previous) {
          this.current?.native.close();
          this.current = undefined;
        }
        throw e;
      } finally { this.preparing = false; }
    } else {
      if (this.preparing && key !== "safety.poll" && key !== "safety.cancel") {
        throw new DomainError("CONFLICT", "a new snapshot is replacing the previous approval scope");
      }
      const current = this.current;
      if (!current || current.pin.id !== session.id) throw new DomainError("NOT_FOUND", "prepare a snapshot for this session first");
      const control = key === "safety.poll" || key === "safety.cancel";
      if (!control && (current.pin.mode !== session.mode || current.pin.policy !== session.policy || current.pin.policyVersion !== session.policyVersion)) {
        throw new DomainError("CONFLICT", "mode or policy changed; prepare a new command and approval");
      }
      const { sessionId: _sessionId, ...args } = p;
      void _sessionId;
      const nativeMethod = { "safety.assess": "broker.assess", "safety.decide": "broker.decide", "safety.start": "process.start", "safety.poll": "process.poll", "safety.cancel": "process.cancel" }[key];
      try {
        result = await current.native.request(nativeMethod, args);
      } catch (error) {
        if (error instanceof DomainError && error.code === "UNKNOWN_OUTCOME") {
          current.native.close();
          if (this.current === current) this.current = undefined;
        }
        throw error;
      }
    }
    const resultChecked = spec.result.safeParse(result);
    if (!resultChecked.success) {
      const current = this.current;
      current?.native.close();
      this.current = undefined;
      const uncertain = key === "safety.decide" || key === "safety.start";
      throw new DomainError(uncertain ? "UNKNOWN_OUTCOME" : "PROTOCOL_ERROR", "native result failed safety contract validation; reconcile before retrying");
    }
    return resultChecked.data;
  }

  dispose(): void { this.disposed = true; this.generation++; this.current?.native.close(); this.current = undefined; }
}
