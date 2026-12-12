import type { OrchestratorApprovalRecord, OrchestratorRun } from "@agent-studio/contracts";

/** Bounded orchestration metadata shares the existing transaction/event owner. */
export interface OrchestrationRepository {
  run(id: string): OrchestratorRun | undefined;
  runs(sessionId: string): OrchestratorRun[];
  saveRun(value: OrchestratorRun): void;
  approval(runId: string, phase: "plan" | "edits"): OrchestratorApprovalRecord | undefined;
  saveApproval(value: OrchestratorApprovalRecord): void;
}
