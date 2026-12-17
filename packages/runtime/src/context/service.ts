/** Scoped, read-only context application port; the existing broker and SQLite owner retain authority. */
import { createHash } from "node:crypto";
import { ProjectContextRuntimeMethods, ContextRuntimeMethods, ContextSnapshot, CONTEXT_ENGINE_VERSION, type ContextRuntimeMethod, type Session } from "@agent-studio/contracts";
import type { RuntimeService } from "../application/runtime-service.js";
import type { ReviewService } from "../review/review-service.js";
import type { UnitOfWork, Clock, IdGenerator } from "../ports/index.js";
import { DomainError, isDomainError } from "../domain/errors.js";
import { contextHash, snapshotIdentity, createEvidence, packContext } from "./engine.js";
import type { ScopedReadPort, SourceFile } from "./read-cache.js";
export interface ContextServiceDeps { service: RuntimeService; review: Pick<ReviewService, "withExclusive">; uow: UnitOfWork; ids: IdGenerator; clock: Clock; reads: ScopedReadPort }
export class ContextService {
  private disposed = false;
  private operation: Promise<unknown> | undefined;
  constructor(private readonly deps: ContextServiceDeps) {}
  private pin(pin: Session, digest?: string) {
    const now = this.deps.service.getSession(pin.id);
    if (this.disposed || now.status === "closed" || now.workspaceId !== pin.workspaceId || now.mode !== pin.mode || now.policy !== pin.policy || now.policyVersion !== pin.policyVersion || digest && this.deps.service.workflowModel(pin.id).modelDigest !== digest) {
      this.deps.reads.invalidate(i => i.sessionId === pin.id);
      throw new DomainError("STALE_BASE", "context session, policy or selected model changed");
    }
  }
  private model(id: string) {
    const value = this.deps.service.workflowModel(id);
    const contextTokens = this.deps.uow.read(tx => tx.models.getModel(value.model.connectionId, value.model.modelId)?.capabilities.contextTokens ?? null);
    return { ...value, contextTokens };
  }
  async handle(method: string, raw: unknown): Promise<unknown> {
    if (this.disposed) throw new DomainError("CANCELLED", "context service stopped");
    if (method === "context.chat") return this.sendChat(raw);
    if (!Object.hasOwn(ContextRuntimeMethods, method)) throw new DomainError("INVALID_MESSAGE", "unknown context method");
    const key = method as ContextRuntimeMethod, parsed = ContextRuntimeMethods[key].params.safeParse(raw);
    if (!parsed.success) throw new DomainError("INVALID_MESSAGE", "invalid context parameters");
    if (this.operation) throw new DomainError("CONFLICT", "another context operation is pending");
    const operation = this.execute(key, parsed.data); this.operation = operation;
    try { return ContextRuntimeMethods[key].result.parse(await operation); }
    catch (error) {
      if (!["context.model", "context.clearCache"].includes(key) && isDomainError(error)) {
        const session = this.deps.service.getSession(parsed.data.sessionId);
        if (session.status === "active") this.deps.service.recordEvent(session.id, { kind: "context.refused", operation: key as "context.prepare" | "context.get" | "context.search" | "context.pack", code: error.code });
      }
      throw error;
    } finally { this.operation = undefined; }
  }
  private async sendChat(raw: unknown): Promise<{runId:string}> {
    const parsed = ProjectContextRuntimeMethods["context.chat"].params.safeParse(raw);
    if(!parsed.success)throw new DomainError("INVALID_MESSAGE","Invalid project context chat parameters.");
    const input = parsed.data;
    if (this.operation) throw new DomainError("CONFLICT", "another context operation is pending");
    const operation = (async () => {
      try {
        const {text, expectedPackDigest, ...params} = input;
        const pack = await this.execute("context.pack", params) as import("@agent-studio/contracts").ContextPack;
        if (pack.packDigest !== expectedPackDigest) throw new DomainError("STALE_BASE", "Approved context differs from the current pack; preview and approve it again.");
        const snapshot = this.deps.uow.read(tx => tx.context.snapshot(input.sessionId, input.snapshotId));
        if (!snapshot) throw new DomainError("POLICY_DENIED", "Context snapshot is unavailable.");
        if(input.requiredPaths.length!==snapshot.scope.length || snapshot.scope.some(path=>!input.requiredPaths.includes(path)))throw new DomainError("POLICY_DENIED","All approved project files must be retained whole.");
        const pin = this.deps.service.getSession(input.sessionId); this.pin(pin, snapshot.modelDigest);
        return this.deps.service.chatSend({sessionId:input.sessionId,text}, {pack,modelDigest:snapshot.modelDigest});
      } catch (error) {
        if (isDomainError(error)) this.deps.service.recordEvent(input.sessionId,{kind:"context.chat_refused",code:error.code});
        throw error;
      }
    })();
    this.operation = operation;
    try { return await operation; } finally { this.operation = undefined; }
  }
  private async capture(pin: Session, digest: string, scope?: string[], expected?: ContextSnapshot, reads?: { hits: number; loads: number; coalesced: number }) {
    return this.deps.review.withExclusive(async request => {
      try {
        await request("patch.prepare", { sessionId: pin.id }); this.pin(pin, digest);
        const workspace = await request("patch.workspace", { sessionId: pin.id }) as { strictExecution: boolean; baseCommit: string; snapshotDigest: string; reason?: string | null } | null;
        this.pin(pin, digest);
        if (!workspace) {
          this.deps.reads.invalidate(i => i.sessionId === pin.id);
          throw new DomainError("STALE_BASE", "native workspace snapshot is unavailable; restore a supported clean source base before capturing context");
        }
        if (!workspace.strictExecution) throw new DomainError("UNSUPPORTED_ISOLATION", `context requires a trusted clean local snapshot. ${workspace?.reason?.slice(0,512)??""}`.trim());
        if (expected && (expected.baseCommit !== workspace.baseCommit || expected.baseManifestHash !== workspace.snapshotDigest)) {
          this.deps.reads.invalidate(i => i.sessionId === pin.id);
          throw new DomainError("STALE_BASE", "context base changed; capture a new scoped snapshot");
        }
        const files: SourceFile[] = [];
        for (const path of scope ?? []) {
          const file = await this.deps.reads.get({ workspaceId: pin.workspaceId, sessionId: pin.id, mode: pin.mode, policy: pin.policy, policyVersion: pin.policyVersion, modelDigest: digest, baseCommit: workspace.baseCommit, snapshotDigest: workspace.snapshotDigest, scope: scope!, path }, async () => {
            const { text } = await request("patch.base.content", { sessionId: pin.id, path }) as { text: string };
            if (Buffer.byteLength(text) > 16384) throw new DomainError("BUDGET_EXCEEDED", "context source file exceeds 16 KiB; narrow the selected files");
            return { path, text, hash: createHash("sha256").update(text).digest("hex") };
          }, undefined, undefined, outcome => { if (reads) { if (outcome === "hit") reads.hits++; else if (outcome === "load") reads.loads++; else reads.coalesced++; } });
          if (Buffer.byteLength(file.text) > 16384) throw new DomainError("BUDGET_EXCEEDED", "context source exceeds capture budget");
          this.pin(pin, digest); files.push(file);
        }
        return { workspace, files };
      } finally { await request("patch.close", { sessionId: pin.id }); }
    });
  }
  private async execute(method: ContextRuntimeMethod, raw: unknown): Promise<unknown> {
    const common = ContextRuntimeMethods[method].params.parse(raw), pin = this.deps.service.getSession(common.sessionId); this.pin(pin);
    if (method === "context.clearCache") {
      const result = { invalidatedReads: this.deps.reads.invalidate(i => i.sessionId === pin.id) };
      this.deps.service.recordEvent(pin.id, { kind: "context.cache_cleared", ...result }); return result;
    }
    const model = this.model(pin.id);
    if (method === "context.model") return model;
    if (method === "context.prepare") {
      const p = ContextRuntimeMethods[method].params.parse(raw);
      if (p.expectedModelDigest !== model.modelDigest) throw new DomainError("STALE_BASE", "selected model changed before context selection");
      if (new Set(p.scope).size !== p.scope.length) throw new DomainError("INVALID_MESSAGE", "duplicate context paths");
      const reads = { hits: 0, loads: 0, coalesced: 0 };
      const scope = [...p.scope].sort(), { workspace, files } = await this.capture(pin, model.modelDigest, scope, undefined, reads); this.pin(pin, model.modelDigest);
      const { contextTokens: _capacity, ...selection } = model; void _capacity;
      const candidate = { id: this.deps.ids.uuid(), sessionId: pin.id, workspaceId: pin.workspaceId, mode: pin.mode, policy: pin.policy, policyVersion: pin.policyVersion, ...selection, baseCommit: workspace.baseCommit, baseManifestHash: workspace.snapshotDigest, scope, files: files.map(f => ({ path: f.path, hash: f.hash })), snapshotDigest: "0".repeat(64), engineVersion: CONTEXT_ENGINE_VERSION, createdAt: this.deps.clock.nowIso() };
      const snapshot = ContextSnapshot.parse({ ...candidate, snapshotDigest: contextHash(snapshotIdentity(candidate)) });
      const old = this.deps.uow.read(tx => tx.context.find(pin.id, snapshot.snapshotDigest));
      const prepared = { kind: "context.prepared" as const, snapshotId: old?.id ?? snapshot.id, snapshotDigest: snapshot.snapshotDigest, model: model.model, paths: scope, reusedSnapshot: !!old, cacheHits: reads.hits, sourceLoads: reads.loads, coalescedReads: reads.coalesced };
      if (old) { this.deps.service.recordEvent(pin.id, prepared); return old; }
      const evidence = createEvidence(snapshot, files);
      return this.deps.service.reviewTransaction(pin.id, prepared, tx => { tx.context.save(snapshot, files, evidence); return snapshot; });
    }
    const p = ContextRuntimeMethods[method].params.parse(raw) as { snapshotId: string; snapshotDigest?: string };
    const snapshot = this.deps.uow.read(tx => tx.context.snapshot(pin.id, p.snapshotId));
    if (!snapshot) throw new DomainError("POLICY_DENIED", "context snapshot belongs to another session or does not exist");
    if (snapshot.workspaceId !== pin.workspaceId || snapshot.mode !== pin.mode || snapshot.policy !== pin.policy || snapshot.policyVersion !== pin.policyVersion || snapshot.modelDigest !== model.modelDigest || p.snapshotDigest && p.snapshotDigest !== snapshot.snapshotDigest) {
      this.deps.reads.invalidate(i => i.sessionId === pin.id);
      throw new DomainError("STALE_BASE", "context scope, model or policy is stale");
    }
    await this.capture(pin, model.modelDigest, undefined, snapshot); this.pin(pin, model.modelDigest);
    if (method === "context.get") return snapshot;
    if (method === "context.search") {
      const input = ContextRuntimeMethods[method].params.parse(raw);
      const items = this.deps.uow.read(tx => tx.context.search(pin.id, snapshot.id, input.query, input.limit));
      this.deps.service.recordEvent(pin.id, { kind: "context.queried", snapshotId: snapshot.id, queryDigest: contextHash(input.query), packDigest: null, itemCount: items.length });
      return { items, queryDigest: contextHash(input.query) };
    }
    const input = ContextRuntimeMethods["context.pack"].params.parse(raw);
    if (new Set(input.requiredPaths).size !== input.requiredPaths.length || input.requiredPaths.some(path => !snapshot.scope.includes(path))) throw new DomainError("POLICY_DENIED", "required evidence is outside the captured scope");
    const mandatory = this.deps.uow.read(tx => tx.context.evidence(pin.id, snapshot.id, "file")).filter(e => input.requiredPaths.includes(e.path));
    const optional = this.deps.uow.read(tx => tx.context.search(pin.id, snapshot.id, input.query, 16));
    const pack = packContext({ snapshot, query: input.query, required: input.required, mandatory, optional, budget: input.budget, modelContextTokens: model.contextTokens });
    this.deps.service.recordEvent(pin.id, { kind: "context.packed", snapshotId: snapshot.id, packDigest: pack.packDigest, model: model.model, inputBytes: pack.inputBytes, estimatedInputTokens: pack.estimatedInputTokens, budget: pack.budget, requiredIds: pack.payload.required.map(r => r.id), decisions: pack.decisions });
    return pack;
  }
  async close(): Promise<void> { this.disposed = true; await this.operation?.catch(() => {}); this.deps.reads.invalidate(); }
}
