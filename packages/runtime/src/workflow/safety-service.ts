import { NativeSafetyConnection } from "../adapters/native-safety.js";
import { DomainError } from "../domain/errors.js";
import type { RuntimeService } from "../application/runtime-service.js";
import { SafetyRuntimeMethods, SafetyRunState, SafetyPrepared, type Session, type SafetyRuntimeMethod, type NativeSafetyConfig } from "@agent-studio/contracts";

/** One authoritative native connection for the workspace. No model provider receives this port. */
export class SafetyService {
  private current: { pin: Session; native: NativeSafetyConnection } | undefined;
  private preparing = false;
  private generation = 0;
  private disposed = false;
  private mcpLeases = 0;
  private patchLeases = 0;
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
      if (this.patchLeases > 0) throw new DomainError("CONFLICT", "a patch review is open; finish it or use Release Patch Review before running a command");
      if (this.mcpLeases > 0) throw new DomainError("CONFLICT", "disconnect MCP servers before replacing their pinned native snapshot");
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
      // A patch lease replaces the broker under the same session pin; ordinary controls must not observe, cancel
      // or authorize its verification. acquirePatch refuses while an ordinary command runs, so none is stranded.
      if (this.patchLeases > 0) throw new DomainError("CONFLICT", "patch review owns the native process; use the patch verification controls or close patch review");
      if (key === "safety.start" && this.mcpLeases > 0) throw new DomainError("CONFLICT", "disconnect MCP servers before starting a scratch-mutating command");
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

  /** Shares the existing workspace broker and immutable bootstrap scope; never opens a second journal
   * owner. Read-only modes may acquire policy service, while command authorization remains denied.
   * The initial profile serializes scratch commands and MCP sessions to preserve snapshot identity.
   */
  async acquireMcp(sessionId: string): Promise<{ native: NativeSafetyConnection; snapshotDigest: string; release(): void }> {
    if (this.patchLeases > 0) throw new DomainError("CONFLICT", "close patch review before connecting MCP servers");
    if (this.disposed || !this.config) throw new DomainError("UNSUPPORTED_ISOLATION", "native MCP authorization is unavailable");
    if (this.preparing) throw new DomainError("CONFLICT", "native workspace preparation is already in progress");
    const pin = this.sessions.getSession(sessionId);
    if (pin.status === "closed") throw new DomainError("POLICY_DENIED", "closed sessions cannot connect MCP servers");
    const same = this.current && this.current.pin.id === pin.id && this.current.pin.mode === pin.mode
      && this.current.pin.policy === pin.policy && this.current.pin.policyVersion === pin.policyVersion;
    if (!same && this.mcpLeases > 0) throw new DomainError("CONFLICT", "disconnect MCP servers before changing their pinned session or permission scope");
    this.preparing = true;
    const generation = this.generation;
    try {
      if (this.current && this.mcpLeases === 0) {
        const run = SafetyRunState.parse(await this.current.native.request("process.poll", {}));
        if (run.state === "running") throw new DomainError("CONFLICT", "wait for the isolated command before connecting MCP");
        if (!same || run.state !== "idle") { this.current.native.close(); this.current = undefined; }
      }
      if (!this.current) {
        const native = await NativeSafetyConnection.open(this.config, pin);
        if (this.disposed || generation !== this.generation) { native.close(); throw new DomainError("CANCELLED", "native MCP preparation cancelled"); }
        this.current = { pin, native };
      }
      const current = this.current;
      const prepared = SafetyPrepared.parse(await current.native.request("snapshot.create", {}));
      if (this.disposed || generation !== this.generation) throw new DomainError("CANCELLED", "native MCP preparation cancelled");
      this.mcpLeases++;
      let released = false;
      return { native: current.native, snapshotDigest: prepared.snapshotDigest, release: () => {
        if (!released) { released = true; this.mcpLeases = Math.max(0, this.mcpLeases - 1); }
      } };
    } finally { this.preparing = false; }
  }

  async acquirePatch(sessionId: string): Promise<{ native: NativeSafetyConnection; release(): void }> {
    if (this.disposed || !this.config) throw new DomainError("UNSUPPORTED_ISOLATION", "native patch gateway is unavailable");
    if (this.preparing || this.mcpLeases > 0) throw new DomainError("CONFLICT", "close MCP connections and active review before opening patch review");
    const pin = this.sessions.getSession(sessionId);
    if (pin.status === "closed") throw new DomainError("POLICY_DENIED", "closed sessions cannot open patch review");
    this.preparing = true; const generation = this.generation;
    try {
      if (this.current) {
        if (!this.current.native.isClosed) {
          const state = SafetyRunState.parse(await this.current.native.request("process.poll", {}));
          if (state.state === "running") throw new DomainError("CONFLICT", "wait for the isolated command before patch review");
        }
        this.current.native.close(); this.current = undefined;
      }
      const native = await NativeSafetyConnection.open(this.config, pin);
      if (this.disposed || generation !== this.generation) { native.close(); throw new DomainError("CANCELLED", "patch preparation cancelled"); }
      this.current = { pin, native }; this.patchLeases++; this.mcpLeases++;
      let released = false;
      return { native, release: () => {
        if (released) return; released = true; this.patchLeases = Math.max(0, this.patchLeases - 1); this.mcpLeases = Math.max(0, this.mcpLeases - 1);
        if (this.current?.native === native) { native.close(); this.current = undefined; }
      } };
    } finally { this.preparing = false; }
  }

  dispose(): void { this.disposed = true; this.generation++; this.mcpLeases = 0; this.current?.native.close(); this.current = undefined; }
}
