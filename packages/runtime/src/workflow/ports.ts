import type { WorkflowApprovalRecord, WorkflowPlanView, WorkflowTask } from "@agent-studio/contracts";

/** Workflow metadata shares the runtime's existing transaction and event owner. */
export interface WorkflowRepository {
  plan(id: string): WorkflowPlanView | undefined;
  plans(sessionId: string): WorkflowPlanView[];
  savePlan(view: WorkflowPlanView): void;
  approval(planRevisionId: string): WorkflowApprovalRecord | undefined;
  saveApproval(record: WorkflowApprovalRecord): void;
  task(id: string): WorkflowTask | undefined;
  tasks(sessionId: string): WorkflowTask[];
  saveTask(task: WorkflowTask): void;
}
