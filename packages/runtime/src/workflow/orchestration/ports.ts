import type {OrchestratorPlan,OrchestratorRun,OrchestratorTarget,Usage} from '@agent-studio/contracts';
export type SchedulerSnapshot=Pick<OrchestratorRun,'state'|'tasks'|'ledger'|'edits'|'editsDigest'|'error'>;
export interface SchedulerInference {taskId:string;target:OrchestratorTarget;packet:unknown;phase:'worker'|'judge';maxContextBytes:number;maxOutputTokens:number;dataPolicy:'local_only'|'cloud_allowed'}
export interface SchedulerDeps {plan:OrchestratorPlan;infer:(input:SchedulerInference,signal:AbortSignal)=>Promise<{text:string;usage:Usage}>;onChange:(snapshot:SchedulerSnapshot)=>void;now?:()=>string}
