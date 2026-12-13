import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ModelAssetManager } from '../src/models/assets.js';
import type { ModelConnection } from '@agent-studio/contracts';
import type { HttpRequest, HttpTransport } from '../src/models/types.js';
const sid = '00000000-0000-4000-8000-000000000001', cid = '00000000-0000-4000-8000-000000000002';
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0))
    rmSync(d, { recursive: true, force: true }); });
function fixture() {
    let connection: ModelConnection = { id: cid, kind: 'ollama', label: 'Local', baseUrl: 'http://127.0.0.1:11434', allowedHosts: ['127.0.0.1'], billing: 'local', dataPolicy: 'local_only', credentialRef: null, pricing: null, createdAt: '2026-12-13T00:00:00.000Z' };
    const calls: HttpRequest[] = [], audit: string[] = [];
    let bytes = 0;
    let fail = false;
    const http: HttpTransport = { request: async (req, signal) => { calls.push(req); if (signal.aborted)
            throw Error('cancelled'); if (req.streamBody)
            for await (const b of req.streamBody)
                bytes += b.byteLength; return { status: 200, header: () => null, text: async () => '', body: (async function* () { yield Buffer.from(fail ? '{}\n' : '{"status":"success"}\n'); })() }; } };
    const m = new ModelAssetManager({ connection: () => connection, session: () => ({ id: sid, workspaceId: 'ws', policyVersion: 0 }), http: () => http, audit: (_s, text) => audit.push(text) });
    return { m, calls, audit, get bytes() { return bytes; }, change: () => { connection = { ...connection, baseUrl: 'http://127.0.0.1:9999' }; }, remote: () => { connection = { ...connection, baseUrl: 'https://example.invalid', allowedHosts: ['example.invalid'], dataPolicy: 'cloud_allowed' }; }, fail: () => { fail = true; } };
}
async function terminal(f: ReturnType<typeof fixture>, id: string) { for (let i = 0; i < 100; i++) {
    const s = f.m.status(sid, id);
    if (s.phase !== 'running')
        return s;
    await new Promise(r => setTimeout(r, 2));
} throw Error('fixture deadline'); }
describe('explicit model asset approval', () => {
    it('returns the exact prepared endpoint for the human confirmation',async()=>{
        const f=fixture();f.change();const p=f.m.prepare({sessionId:sid,connectionId:cid,operation:'pull',model:'example'});
        expect(p.message).toContain('http://127.0.0.1:9999');expect(p.message).not.toContain('11434');await f.m.close();
    });
    it('keeps failed terminal evidence unknown without an unhandled background rejection', async () => {
        const f=fixture();
        const ports=(f.m as unknown as {ports:{audit:(session:string,message:string)=>void}}).ports;
        ports.audit=(_s,message)=>{if(message.includes('succeeded')||message.includes(': unknown'))throw Error('journal unavailable');};
        const p=f.m.prepare({sessionId:sid,connectionId:cid,operation:'pull',model:'example'});f.m.start(sid,p.id,p.requestHash);
        await new Promise(r=>setTimeout(r,10));await f.m.close();expect(f.m.status(sid,p.id).phase).toBe('unknown');
    });
    it('rejects forged request hashes, changed subjects and untrusted extra authority', async () => { const f = fixture(); const p = f.m.prepare({ sessionId: sid, connectionId: cid, operation: 'pull', model: 'example:small' }); expect(() => f.m.start(sid, p.id, 'b'.repeat(64))).toThrow(); expect(() => f.m.status(cid, p.id)).toThrow(); await expect(f.m.handle('modelAssets.prepare', { sessionId: sid, connectionId: cid, operation: 'pull', model: 'example', approved: true })).rejects.toMatchObject({ code: 'INVALID_MESSAGE' }); expect(f.calls).toHaveLength(0); await f.m.close(); });
    it('bounds cancellation even when the transport ignores abort and blocks replacing active work', async () => { let calls = 0; const base = fixture(); const m = new ModelAssetManager({ session: () => ({ id: sid, workspaceId: 'ws', policyVersion: 0 }), connection: () => ({ id: cid, kind: 'ollama', label: 'Local', baseUrl: 'http://127.0.0.1:11434', allowedHosts: ['127.0.0.1'], billing: 'local', dataPolicy: 'local_only', credentialRef: null, pricing: null, createdAt: '2026-12-13T00:00:00.000Z' }), audit: () => { }, http: () => ({ request: () => { calls++; return new Promise(() => { }); } }) }); const request = { sessionId: sid, connectionId: cid, operation: 'pull' as const, model: 'example' }; const p = m.prepare(request); m.start(sid, p.id, p.requestHash); m.cancel(sid, p.id); expect(() => m.prepare(request)).toThrow(); await m.close(); expect(m.status(sid, p.id).phase).toBe('unknown'); expect(calls).toBe(1); await base.m.close(); });
    it('does nothing before approval, consumes an exact preparation once and audits its outcome', async () => { const f = fixture(); const p = f.m.prepare({ sessionId: sid, connectionId: cid, operation: 'pull', model: 'example:small' }); expect(f.calls).toHaveLength(0); f.m.start(sid, p.id, p.requestHash); await expect(terminal(f, p.id)).resolves.toMatchObject({ phase: 'succeeded' }); expect(f.calls).toHaveLength(1); expect(() => f.m.start(sid, p.id, p.requestHash)).toThrow(); expect(f.audit.join(' ')).toContain('approved'); await f.m.close(); });
    it('rejects connection changes and remote management before dispatch', async () => { const f = fixture(); const p = f.m.prepare({ sessionId: sid, connectionId: cid, operation: 'pull', model: 'example:small' }); f.change(); expect(() => f.m.start(sid, p.id, p.requestHash)).toThrow(); expect(f.calls).toHaveLength(0); f.remote(); expect(() => f.m.prepare({ sessionId: sid, connectionId: cid, operation: 'pull', model: 'example:small' })).toThrow(); await f.m.close(); });
    it('cancellation before approval sends no request; missing success is never accepted', async () => { const f = fixture(); let p = f.m.prepare({ sessionId: sid, connectionId: cid, operation: 'pull', model: 'example:small' }); f.m.cancel(sid, p.id); expect(() => f.m.start(sid, p.id, p.requestHash)).toThrow(); expect(f.calls).toHaveLength(0); p = f.m.prepare({ sessionId: sid, connectionId: cid, operation: 'pull', model: 'example:small' }); f.fail(); f.m.start(sid, p.id, p.requestHash); expect((await terminal(f, p.id)).phase).toBe('unknown'); await f.m.close(); });
    it('streams an explicitly selected GGUF file through blob upload and create, without putting bytes in RPC', async () => { const f = fixture(), dir = mkdtempSync(join(tmpdir(), 'asset-test-')); dirs.push(dir); const path = join(dir, 'model.gguf'); writeFileSync(path, Buffer.concat([Buffer.from('GGUF'), Buffer.alloc(128 * 1024)])); const p = f.m.prepare({ sessionId: sid, connectionId: cid, operation: 'import', model: 'imported:local', path }); f.m.start(sid, p.id, p.requestHash); expect((await terminal(f, p.id)).phase).toBe('succeeded'); expect(f.bytes).toBe(128 * 1024 + 4); expect(f.calls.map(c => new URL(c.url).pathname)).toEqual([expect.stringMatching(/^\/api\/blobs\/sha256:/), '/api/create']); await f.m.close(); });
    it('refuses non-GGUF files and changed files before any upload', async () => { const f = fixture(), dir = mkdtempSync(join(tmpdir(), 'asset-test-')); dirs.push(dir); const path = join(dir, 'bad.gguf'); writeFileSync(path, 'private text'); expect(() => f.m.prepare({ sessionId: sid, connectionId: cid, operation: 'import', model: 'imported', path })).toThrow(); writeFileSync(path, 'GGUF1234'); const p = f.m.prepare({ sessionId: sid, connectionId: cid, operation: 'import', model: 'imported', path }); writeFileSync(path, 'GGUFchanged'); f.m.start(sid, p.id, p.requestHash); expect((await terminal(f, p.id)).phase).toBe('failed'); expect(f.calls).toHaveLength(0); await f.m.close(); });
});
