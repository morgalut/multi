/** Human-only local model administration. No process launch, shell, cloud fallback or model tool. */
import { createHash, randomUUID } from 'node:crypto';
import { constants, lstatSync, openSync, readSync, closeSync, fstatSync, realpathSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';
import { ModelAssetRequest, ModelAssetRuntimeMethods, type ModelAssetState, type ModelConnection } from '@agent-studio/contracts';
import { DomainError } from '../domain/errors.js';
import { BoundedWait } from '../domain/bounded-wait.js';
import { checkEgress, isLoopbackHost } from './transport.js';
import { endpoint, ndjsonLines } from './parsers.js';
import type { HttpTransport, HttpResponse, HttpRequest } from './types.js';
const MAX_FILE = 16 * 1024 ** 3, TIMEOUT = 20 * 60000, TTL = 120000;
type SessionPin = {
    id: string;
    workspaceId: string;
    policyVersion: number;
};
interface Ports {
    connection: (id: string) => ModelConnection;
    session: (id: string) => SessionPin;
    http: (connection: ModelConnection) => HttpTransport;
    audit: (sessionId: string, message: string) => void;
}
type Prepared = {
    request: ModelAssetRequest;
    connection: ModelConnection;
    session: SessionPin;
    filePin: string | null;
};
function refuse(code: 'INVALID_MESSAGE' | 'STALE_BASE' | 'POLICY_DENIED' | 'CONFLICT' | 'UNKNOWN_OUTCOME' | 'BUDGET_EXCEEDED', message: string): never { throw new DomainError(code, message); }
function statPin(s: ReturnType<typeof fstatSync>): string { return [s.dev, s.ino, s.size, s.mtimeMs, s.ctimeMs].join(':'); }
function inspectFileUnsafe(path: string): {
    pin: string;
    bytes: number;
} {
    if (!isAbsolute(path) || resolve(path) !== realpathSync(path) || !path.toLowerCase().endsWith('.gguf') || !lstatSync(path).isFile())
        refuse('INVALID_MESSAGE', 'Choose an absolute regular GGUF file without symlinks.');
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
        const stat = fstatSync(fd), magic = Buffer.alloc(4);
        if (!stat.isFile() || stat.size < 4 || stat.size > MAX_FILE || readSync(fd, magic, 0, 4, 0) !== 4 || magic.toString() !== 'GGUF')
            refuse('INVALID_MESSAGE', 'A single GGUF file between 4 bytes and 16 GiB is required.');
        return { pin: statPin(stat), bytes: stat.size };
    }
    finally {
        closeSync(fd);
    }
}
function inspectFile(path: string): {
    pin: string;
    bytes: number;
} { try {
    return inspectFileUnsafe(path);
}
catch (e) {
    if (e instanceof DomainError)
        throw e;
    refuse('INVALID_MESSAGE', 'Cannot read the selected regular GGUF file.');
} }
export class ModelAssetManager {
    private prepared: Prepared | undefined;
    private state: ModelAssetState | undefined;
    private controller: AbortController | undefined;
    private done: Promise<void> | undefined;
    private closed = false;
    private busy = false;
    constructor(private readonly ports: Ports) { }
    async handle(method: string, raw: unknown): Promise<unknown> {
        const spec = ModelAssetRuntimeMethods[method as keyof typeof ModelAssetRuntimeMethods];
        if (!spec)
            refuse('INVALID_MESSAGE', 'Unknown model asset method.');
        const parsed = spec.params.safeParse(raw);
        if (!parsed.success)
            refuse('INVALID_MESSAGE', 'Invalid model asset request.');
        let result: ModelAssetState;
        if (method === 'modelAssets.prepare')
            result = this.prepare(ModelAssetRequest.parse(parsed.data));
        else {
            const p = parsed.data as {
                sessionId: string;
                id: string;
                requestHash?: string;
            };
            result = method === 'modelAssets.start' ? this.start(p.sessionId, p.id, p.requestHash!) : method === 'modelAssets.cancel' ? this.cancel(p.sessionId, p.id) : this.status(p.sessionId, p.id);
        }
        return spec.result.parse(result);
    }
    prepare(raw: ModelAssetRequest): ModelAssetState {
        if (this.closed)
            refuse('CONFLICT', 'Model management is closed.');
        if (this.busy)
            refuse('CONFLICT', 'One model operation is already running.');
        const request = ModelAssetRequest.parse(raw), session = this.ports.session(request.sessionId), connection = structuredClone(this.ports.connection(request.connectionId));
        const url = checkEgress(connection.baseUrl ?? '', connection);
        if (connection.kind !== 'ollama' || connection.dataPolicy !== 'local_only' || !isLoopbackHost(url.hostname))
            refuse('POLICY_DENIED', 'Model downloads/imports require an explicitly configured local-only Ollama connection.');
        const file = request.operation === 'import' ? inspectFile(request.path) : null;
        const prepared = { request: structuredClone(request), session: { ...session }, connection, filePin: file?.pin ?? null };
        const requestHash = createHash('sha256').update(JSON.stringify(prepared)).digest('hex');
        if (this.state?.phase === 'prepared')
            this.audit('superseded');
        this.prepared = prepared;
        this.state = { id: randomUUID(), sessionId: request.sessionId, connectionId: request.connectionId, model: request.model, operation: request.operation, requestHash, phase: 'prepared', message: `Prepared ${request.operation} for ${request.model} on ${url.href}. Waiting for explicit approval.`, fileBytes: file?.bytes ?? null, expiresAt: Date.now() + TTL, error: null };
        this.audit('prepared');
        return { ...this.state };
    }
    status(sessionId: string, id: string): ModelAssetState { if (!this.state || this.state.id !== id || this.state.sessionId !== sessionId)
        throw new DomainError('NOT_FOUND', 'Model operation is not retained in this worker; inspect the server before trying again.'); return { ...this.state }; }
    start(sessionId: string, id: string, requestHash: string): ModelAssetState {
        const state = this.status(sessionId, id), p = this.prepared!;
        if (this.closed || state.phase !== 'prepared' || state.requestHash !== requestHash || Date.now() > state.expiresAt)
            refuse('STALE_BASE', 'Model approval is stale or already consumed.');
        if (JSON.stringify(this.ports.session(sessionId)) !== JSON.stringify(p.session))
            refuse('STALE_BASE', 'Session or policy changed; prepare again.');
        this.checkConnection(p);
        this.audit('approved');
        this.state!.phase = 'running';
        this.controller = new AbortController();
        this.busy = true;
        this.done = this.drive(p, this.controller).finally(() => { this.busy = false; });
        // State is already unknown when terminal evidence fails; never crash the worker on a detached rejection.
        void this.done.catch(() => {});
        return { ...this.state! };
    }
    cancel(sessionId: string, id: string): ModelAssetState {
        this.status(sessionId, id);
        if (this.state!.phase === 'prepared') {
            this.state!.phase = 'failed';
            this.state!.message = 'Cancelled before dispatch.';
            this.audit('denied');
        }
        else if (this.state!.phase === 'running') {
            this.controller?.abort();
            this.state!.phase = 'unknown';
            this.state!.message = 'Local transfer cancelled; server completion and partial files are unverified.';
            this.audit('cancel_requested');
        }
        return { ...this.state! };
    }
    async close(): Promise<void> { this.closed = true; this.controller?.abort(); await this.done?.catch(() => {}); }
    private audit(phase: string): void { const s = this.state!; this.ports.audit(s.sessionId, `Model asset ${s.id}: ${phase}; ${s.operation}; model=${s.model}; request=${s.requestHash}`); }
    private checkConnection(p: Prepared): void { if (JSON.stringify(this.ports.connection(p.request.connectionId)) !== JSON.stringify(p.connection))
        refuse('STALE_BASE', 'Connection changed; no further model-management request was dispatched.'); }
    private async drive(p: Prepared, controller: AbortController): Promise<void> {
        const deadline = Date.now() + TIMEOUT, signal = AbortSignal.any([controller.signal, AbortSignal.timeout(TIMEOUT)]), wait = new BoundedWait(signal, 100, 16384);
        let dispatched = false;
        let file: Awaited<ReturnType<typeof open>> | undefined;
        const check = () => { if (signal.aborted || Date.now() >= deadline)
            refuse('UNKNOWN_OUTCOME', 'Model operation stopped; inspect the local server before retrying.'); };
        const send = async (path: string, options: Pick<HttpRequest, 'body' | 'streamBody' | 'headers'>): Promise<HttpResponse> => { check(); this.checkConnection(p); dispatched = true; return wait.run(() => this.ports.http(p.connection).request({ method: 'POST', allowRedirects: false, url: endpoint(p.connection.baseUrl, path), credential: p.connection.credentialRef ? { kind: 'bearer' } : { kind: 'none' }, timeoutMs: Math.max(1, deadline - Date.now()), ...options }, signal)); };
        try {
            let body: Record<string, unknown> = { model: p.request.model, stream: true };
            if (p.request.operation === 'import') {
                file = await open(p.request.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
                const f = file;
                if (statPin(await f.stat()) !== p.filePin)
                    refuse('STALE_BASE', 'GGUF file changed after preparation.');
                this.state!.message = 'Hashing GGUF file with bounded memory.';
                const hash = createHash('sha256');
                let bytes = 0;
                for await (const chunk of f.createReadStream({ start: 0, autoClose: false, highWaterMark: 65536, signal })) {
                    check();
                    bytes += chunk.length;
                    if (bytes > (this.state!.fileBytes ?? 0))
                        refuse('STALE_BASE', 'GGUF size changed.');
                    hash.update(chunk);
                }
                if (statPin(await f.stat()) !== p.filePin)
                    refuse('STALE_BASE', 'GGUF changed while hashing.');
                const digest = 'sha256:' + hash.digest('hex');
                this.state!.message = 'Uploading GGUF to the local Ollama model store.';
                const response = await send('/api/blobs/' + digest, { headers: { 'content-type': 'application/octet-stream', 'content-length': String(bytes) }, streamBody: f.createReadStream({ start: 0, autoClose: false, highWaterMark: 65536, signal }) });
                await wait.run(() => response.text(4096));
                if (response.status < 200 || response.status >= 300)
                    throw new DomainError('PROVIDER_UNAVAILABLE', 'The local Ollama server rejected the GGUF upload.');
                if (statPin(await f.stat()) !== p.filePin)
                    refuse('STALE_BASE', 'GGUF changed during upload.');
                body = { ...body, files: { 'model.gguf': digest } };
            }
            const response = await send(p.request.operation === 'pull' ? '/api/pull' : '/api/create', { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
            if (response.status < 200 || response.status >= 300) {
                await wait.run(() => response.text(4096));
                throw new DomainError('PROVIDER_UNAVAILABLE', 'The local Ollama server rejected model management.');
            }
            let received = 0, records = 0, success = false;
            const boundedBody = (async function* () { const iterator = response.body[Symbol.asyncIterator](); try {
                for (;;) {
                    check();
                    const next = await wait.run(() => iterator.next());
                    if (next.done)
                        break;
                    received += next.value.byteLength;
                    if (received > 4 * 1024 * 1024)
                        refuse('BUDGET_EXCEEDED', 'Model progress exceeded its byte budget.');
                    yield next.value;
                }
            }
            finally {
                if (iterator.return)
                    void Promise.resolve(iterator.return()).catch(() => { });
            } })();
            for await (const line of ndjsonLines(boundedBody)) {
                check();
                if (++records > 8192 || success)
                    refuse('BUDGET_EXCEEDED', 'Model progress exceeded its record/terminal budget.');
                const r: unknown = JSON.parse(line);
                if (!r || typeof r !== 'object' || Array.isArray(r) || 'error' in r)
                    throw new DomainError('PROVIDER_UNAVAILABLE', 'Local model server reported an invalid or failed operation.');
                const v = r as Record<string, unknown>;
                success = v['status'] === 'success';
                const completed = v['completed'], total = v['total'];
                this.state!.message = success ? 'Verifying completion.' : typeof completed === 'number' && typeof total === 'number' && Number.isSafeInteger(completed) && Number.isSafeInteger(total) && completed >= 0 && total >= completed ? `Transferred ${completed} / ${total} bytes.` : 'Local Ollama model operation in progress.';
            }
            check();
            this.checkConnection(p);
            if (!success)
                refuse('UNKNOWN_OUTCOME', 'Server stream ended without confirmed success.');
            this.state!.phase = 'succeeded';
            this.state!.message = 'Model is available in the local Ollama store.';
            this.audit('succeeded');
        }
        catch (e) {
            this.state!.phase = dispatched ? 'unknown' : 'failed';
            this.state!.error = e instanceof DomainError ? e.code : 'PROVIDER_UNAVAILABLE';
            this.state!.message = dispatched ? 'Operation did not confirm completion; inspect Ollama for partial files before retrying.' : 'Operation stopped before transfer.';
            this.audit(this.state!.phase);
        }
        finally {
            wait.dispose();
            if (file)
                await file.close().catch(() => { });
        }
    }
}
