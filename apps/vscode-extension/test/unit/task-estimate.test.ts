import {expect,it} from 'vitest';
import type {ModelConnection,ModelInfo} from '@agent-studio/contracts';
import {estimateTask} from '../../src/task-estimate.js';
const spec={id:'code',models:[{connectionId:'c',modelId:'large'}],maxContextBytes:1000,maxOutputTokens:100};
const conn=(over:Partial<ModelConnection>={})=>({id:'c',kind:'openai_compatible',billing:'metered',pricing:{inputPerMTok:1000000,outputPerMTok:2000000},...over}) as ModelConnection;
it('shows configured cloud estimates and accounts for maximum calls across two stages',()=>{const value=estimateTask([spec,{...spec,id:'review'}],[conn()],[],4);expect(value.costMicroUsd).toBe(4800);expect(value.text).toContain('$0.004800');expect(value.text).toContain('not an exact tokenization or provider invoice');});
it('never treats unknown cloud prices or free quota as guaranteed zero',()=>{expect(estimateTask([spec],[conn({pricing:null,billing:'free_quota'})],[],2).costMicroUsd).toBeNull();expect(estimateTask([spec],[],[],2).costMicroUsd).toBeNull();});
it('shows zero API fees for local hardware and flags advertised capability limits',()=>{const c=conn({billing:'local',dataPolicy:'local_only',pricing:null,kind:'ollama'}),m={connectionId:'c',modelId:'large',capabilities:{maxOutputTokens:80,contextTokens:1000}} as ModelInfo;expect(estimateTask([spec],[c],[m],2)).toMatchObject({limited:true,costMicroUsd:0});expect(estimateTask([spec],[c],[m],2).text).toContain('your hardware');});

it('does not block small direct edits using a maximum context allowance; orchestration reserves it strictly',()=>{const m={connectionId:'c',modelId:'large',capabilities:{maxOutputTokens:1000,contextTokens:800}} as ModelInfo;expect(estimateTask([spec],[conn()],[m],2).limited).toBe(false);expect(estimateTask([spec],[conn()],[m],2,true).limited).toBe(true);});
it('does not claim remote APIs are free from a mislabelled billing field',()=>{expect(estimateTask([spec],[conn({billing:'local',dataPolicy:'cloud_allowed',pricing:null})],[],2).costMicroUsd).toBeNull();});
