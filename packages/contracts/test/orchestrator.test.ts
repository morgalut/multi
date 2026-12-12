import {describe,it,expect} from 'vitest';
import {OrchestratorTaskInput,OrchestratorPolicy,OrchestratorModelOutput,OrchestratorRuntimeMethods} from '../src/orchestrator.js';
const id='00000000-0000-4000-8000-000000000001';
export const policy={maxConcurrency:2,maxPerProvider:2,maxPerResource:1,maxCalls:12,maxTokens:200000,maxCostMicroUsd:1000,unknownCost:'reserve',unknownCostReserveMicroUsd:100,timeoutMs:30000,maxAttempts:2,dataPolicy:'local_only'};
const task={id:'write-a',role:'writer',dependsOn:[],readPaths:['a.ts'],writePaths:['a.ts'],instruction:'Correct a',priority:0,models:[{connectionId:id,modelId:'fake-a'}],maxOutputTokens:1024,maxContextBytes:8192};
describe('bounded orchestrator v8 contracts',()=>{
 it('requires explicit scoped roles, targets and bounded policies',()=>{expect(OrchestratorTaskInput.safeParse(task).success).toBe(true);expect(OrchestratorPolicy.safeParse(policy).success).toBe(true);for(const p of [{...policy,maxConcurrency:4},{...policy,maxAttempts:4},{...policy,unknownCostReserveMicroUsd:0}])expect(OrchestratorPolicy.safeParse(p).success).toBe(false);});
 it('rejects authority and tools inside model output',()=>{expect(OrchestratorModelOutput.safeParse({summary:'candidate only',edits:[],verdict:null}).success).toBe(true);expect(OrchestratorModelOutput.safeParse({summary:'candidate only',edits:[],verdict:null,approve:true}).success).toBe(false);});
 it('requires exact plan and edits identities for mutations',()=>{expect(OrchestratorRuntimeMethods['orchestrator.start'].params.safeParse({sessionId:id,runId:id,planDigest:'a'.repeat(64)}).success).toBe(true);expect(OrchestratorRuntimeMethods['orchestrator.integrate'].params.safeParse({sessionId:id,runId:id,planDigest:'a'.repeat(64)}).success).toBe(false);});
});
