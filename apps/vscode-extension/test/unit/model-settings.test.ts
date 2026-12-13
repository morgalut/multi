import { describe, it, expect } from 'vitest';
import { openModelSettings } from '../../src/model-settings.js';
import { ScriptedModelUi } from '../../src/scripted-model-ui.js';
import type { RuntimeRequester, ClientMethod } from '../../src/rpc-client.js';
import { CredentialVault } from '../../src/credentials.js';
import { StructuredLog } from '../../src/structured-log.js';
const sid = '00000000-0000-4000-8000-000000000001', cid = '00000000-0000-4000-8000-000000000002';
function fixture(approved: boolean) {
    const ui = new ScriptedModelUi();
    ui.enqueue(['Download local model', 'Local', 'example:small', approved ? 'Approve' : 'Deny']);
    const calls: string[] = [];
    const state = { id: sid, sessionId: sid, connectionId: cid, model: 'example:small', operation: 'pull', requestHash: 'a'.repeat(64), phase: 'prepared', message: 'Ready', fileBytes: null, expiresAt: Date.now() + 1000, error: null };
    const rpc = { request: async (method: ClientMethod) => { calls.push(method); if (method === 'models.connections.list')
            return [{ id: cid, label: 'Local', kind: 'ollama', dataPolicy: 'local_only', baseUrl: 'http://127.0.0.1:11434' }]; if (method === 'modelAssets.prepare')
            return state; if (method === 'modelAssets.start')
            return { ...state, phase: 'succeeded' }; if (method === 'modelAssets.cancel')
            return { ...state, phase: 'failed' }; if (method === 'models.probe')
            return []; throw Error(method); } } as RuntimeRequester;
    const log = new StructuredLog({ appendLine: () => { } });
    const vault = new CredentialVault({ get: async () => undefined, store: async () => { }, delete: async () => { } }, log.redactor);
    return { calls, deps: { rpc, ui, vault, newId: () => sid, log: () => { }, sessionId: sid, current: null, assertCurrent: () => { }, setModel: async () => { throw Error('No automatic model selection'); } } };
}
describe('gear model settings', () => {
    it('keeps remote Ollama setup on model selection rather than entering the local download catalog',async()=>{
        const f=fixture(false);f.deps.ui.enqueue(['Add API key or local server','Ollama','Remote Ollama','https://ollama.example','Allow','metered','No pricing','fixture-private-key','remote-test']);
        const rpc={request:async(method:ClientMethod,params:unknown)=>{
            f.calls.push(method);
            if(method==='models.connections.upsert')return {...(params as {connection:object}).connection,createdAt:'2026-12-13T00:00:00.000Z'};
            if(method==='models.credentials.provide')return {accepted:true};
            if(method==='models.probe')return [{connectionId:sid,modelId:'remote-test',displayName:'remote-test'}];
            throw Error(method);
        }} as RuntimeRequester;
        let selected=false;await openModelSettings({...f.deps,rpc,setModel:async()=>{selected=true;return {} as never;}});
        expect(selected).toBe(true);expect(f.deps.ui.remaining()).toBe(0);expect(f.calls).not.toContain('modelAssets.prepare');
    });
    it('shows the runtime-pinned endpoint rather than a potentially stale picker URL',async()=>{
        const f=fixture(false),original=f.deps.rpc;
        const rpc={request:async(method:ClientMethod,params:never)=>{const value=await original.request(method,params);return method==='modelAssets.prepare'?{...(value as object),message:'Prepared pull for example:small on http://127.0.0.1:9999/.'}:value;}} as RuntimeRequester;
        await openModelSettings({...f.deps,rpc});const text=f.deps.ui.prompts().find(p=>p.kind==='confirm')?.shown.join(' ');
        expect(text).toContain('http://127.0.0.1:9999');expect(text).not.toContain('http://127.0.0.1:11434');
    });
    it.each([false,true])('catalog download preserves explicit consent: approved=%s',async approved=>{
        const f=fixture(approved);f.deps.ui.enqueue(['Browse local models','Local','Download qwen2.5-coder:1.5b',approved?'Approve':'Deny']);
        await openModelSettings(f.deps);
        expect(f.calls).toEqual(['models.connections.list','models.probe','modelAssets.prepare',approved?'modelAssets.start':'modelAssets.cancel',...(approved?['models.probe']:[])]);
        expect(f.deps.ui.remaining()).toBe(0);
    });
    it('account inspection never starts login, imports credentials or falls back automatically',async()=>{
        const f=fixture(false);f.deps.ui.enqueue(['Accounts & sign-in','Claude','Keep current connection']);
        const rpc={request:async(method:ClientMethod)=>{f.calls.push(method);if(method==='harness.inspect')return {productionEnabled:false,detail:'Provider approval and verified isolation required.'};throw Error(method);}} as RuntimeRequester;
        await openModelSettings({...f.deps,rpc});expect(f.calls).toEqual(['harness.inspect']);expect(f.deps.ui.messages().join(' ')).toContain('Account sign-in is not enabled');
    });
    it('denial never starts a download', async () => { const f = fixture(false); await openModelSettings(f.deps); expect(f.calls).toEqual(['models.connections.list', 'modelAssets.prepare', 'modelAssets.cancel']); });
    it('starts only the explicitly approved operation and probes after confirmed completion', async () => { const f = fixture(true); await openModelSettings(f.deps); expect(f.calls).toEqual(['models.connections.list', 'modelAssets.prepare', 'modelAssets.start', 'models.probe']); });
});
