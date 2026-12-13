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
    it('denial never starts a download', async () => { const f = fixture(false); await openModelSettings(f.deps); expect(f.calls).toEqual(['models.connections.list', 'modelAssets.prepare', 'modelAssets.cancel']); });
    it('starts only the explicitly approved operation and probes after confirmed completion', async () => { const f = fixture(true); await openModelSettings(f.deps); expect(f.calls).toEqual(['models.connections.list', 'modelAssets.prepare', 'modelAssets.start', 'models.probe']); });
});
