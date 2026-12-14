import { listModelConnections, listModelCatalog, probeModelCatalog } from "./model-catalog.js";
import { localModelChoices } from "./local-models.js";
import { stageModelChoices, type ModelStage } from "./model-stages.js";
/** Gear entry point. Secrets stay in native password prompts; webviews send no credentials or paths. */
import { setTimeout as pause } from 'node:timers/promises';
import { LocalModelName, type ModelAssetRequest, type ModelAssetState, type ModelBinding, type ModelRef, type ModelInfo, type ModelConnection } from '@agent-studio/contracts';
import { parseBaseUrl, addModelConnection, removeModelConnection, refreshModels, selectModel, type ModelFlowDeps, type ModelUi } from './model-commands.js';
import { credentialRefFor, validateSecret } from './credentials.js';
export interface ModelSettingsDeps extends ModelFlowDeps {
    readonly sessionId: string;
    readonly current: ModelBinding | null;
    readonly assertCurrent: () => void;
    readonly setModel: (model: ModelRef, fallback: ModelRef | null) => Promise<ModelBinding>;
    readonly configureTasks?: () => Promise<void>;
    readonly progress?: <T>(run: (signal: AbortSignal, report: (message: string) => void) => Promise<T>) => Promise<T>;
}
export async function openModelSettings(deps: ModelSettingsDeps): Promise<void> {
    const original = deps.ui;
    const ui: ModelUi = { ...original, pick: async (items, opts) => { deps.assertCurrent(); const v = await original.pick(items, opts); deps.assertCurrent(); return v; }, input: async (req) => { deps.assertCurrent(); const v = await original.input(req); deps.assertCurrent(); return v; }, confirm: async (...args) => { deps.assertCurrent(); const v = await original.confirm(...args); deps.assertCurrent(); return v; }, info: m => original.info(m), warn: m => original.warn(m) };
    const d = { ...deps, ui };
    const action = await ui.pick([
        { label: 'Connect local Ollama (no API key)', detail: 'Connect to the local server, browse models and download public weights without a key.', value: 'local' },
        { label: 'Use local Ollama without API key', detail: 'Remove a credential requirement from an existing local Ollama connection.', value: 'noauth' },
        { label: 'Add API key or local server', detail: 'Cloud API credentials, Ollama, LM Studio or another OpenAI-compatible endpoint.', value: 'add' },
        { label: 'Choose model for a stage', detail: 'Compare capabilities for planning, coding and review; applies to the next action.', value: 'stage' },
        { label: 'Assign models to orchestration tasks', detail: 'Choose a model for each task before reviewing a new immutable plan.', value: 'tasks' },
        { label: 'Browse local models', detail: 'Pick an installed model or explicitly download and use a catalog model.', value: 'browse' },
        { label: 'Accounts & sign-in', detail: 'Review ChatGPT/Codex, Gemini and Claude account access and API setup.', value: 'accounts' },
        { label: 'Select chat model', detail: 'Choose a configured real model for future messages.', value: 'select' },
        { label: 'Update API key', detail: 'Store a replacement key in VS Code SecretStorage.', value: 'key' },
        { label: 'Import local GGUF path', detail: 'Stream a selected local model file into your local Ollama store.', value: 'import' },
        { label: 'Download local model', detail: 'Ask your local Ollama server to download a named model.', value: 'pull' },
        { label: 'Refresh models', value: 'refresh' }, { label: 'Remove connection', value: 'remove' },
    ], { title: 'Agent Studio model settings', placeHolder: 'Saved API keys work across projects; model choices stay per session' });
    if (!action)
        return;
    const use = async (models: readonly ModelInfo[]) => {
        if (!models.length)
            return;
        const picked = await ui.pick(models.map(m => ({ label: m.displayName, description: m.modelId, value: m })), { title: 'Use model for chat', placeHolder: 'Choose the model for future messages; running work keeps its model' });
        if (!picked)
            return;
        deps.assertCurrent();
        await deps.setModel({ connectionId: picked.connectionId, modelId: picked.modelId }, null);
        deps.assertCurrent();
        ui.info(`Chat now uses ${picked.displayName} for future messages.`);
    };
    if (action === 'add' || action === 'local') {
        const added = action === 'local' ? await addModelConnection(d,'ollama',{localOllama:true}) : await addModelConnection(d);
        deps.assertCurrent();
        if (added?.probeError) return;
        if (added?.connection.kind === 'ollama' && added.connection.dataPolicy === 'local_only')
            await browseLocalModels(d, added.connection, use, added.models);
        else if (added)
            await use(added.models);
        return;
    }
    if (action === 'accounts') {
        const account = await ui.pick([
            { label: 'ChatGPT / Codex', detail: 'Official browser sign-in exists; this app bridge is disabled pending isolated credentials and tool mediation.', value: { kind: 'codex_app_server' as const, api: 'openai_compatible' as const } },
            { label: 'Gemini / Google', detail: 'Google sign-in is supported by Gemini CLI; this app has no verified isolated CLI bridge.', value: { kind: 'acp' as const, api: 'gemini' as const } },
            { label: 'Claude', detail: 'API access supported. Offering Claude.ai login in a third-party product requires Anthropic approval.', value: { kind: 'claude_code' as const, api: 'anthropic' as const } },
        ], { title: 'Accounts & sign-in', placeHolder: 'API keys work now; account bridges are unavailable in this build' });
        if (!account) return;
        const profile = await deps.rpc.request('harness.inspect', { sessionId: deps.sessionId, kind: account.kind });
        deps.assertCurrent();
        void profile;
        const message = "Account sign-in is not enabled here. Your API-key connections remain available: choose a model with Change model. Full compatibility details are in Activity.";
        ui.info(message); deps.log('info', message);
        const next = await ui.pick([{ label: 'Configure provider API key', value: 'api' }, { label: 'Keep current connection', value: 'keep' }], { title: 'Account connection unavailable', placeHolder: 'No browser, credential import or account request was started' });
        if (next === 'api') { const added = await addModelConnection(d, account.api); deps.assertCurrent(); if (added) await use(added.models); }
        return;
    }
    if (action === 'tasks') {
        if (deps.configureTasks)
            await deps.configureTasks();
        return;
    }
    if (action === 'stage') {
        const stage = await ui.pick<ModelStage>([{ label: 'Chat', value: 'chat' }, { label: 'Planning', value: 'planning' }, { label: 'Coding', value: 'coding' }, { label: 'Review', value: 'review' }], { title: 'Choose stage', placeHolder: 'Select the next stage; approved work keeps its original model' });
        if (!stage)
            return;
        const connections = await listModelConnections(deps.rpc), models = await listModelCatalog(deps.rpc);
        deps.assertCurrent();
        const choice = await ui.pick(stageModelChoices(stage, models, connections), { title: `Model for ${stage}`, placeHolder: 'Compare known capabilities and costs; quality and unknown capacities are not guaranteed' });
        if (!choice)
            return;
        await deps.setModel(choice.model, null);
        deps.assertCurrent();
        ui.info(`Selected ${choice.info.displayName} for your next ${stage} action. This changes the current session model, not running or approved work. Recreate/reapprove a pinned plan when changing its model.`);
        return;
    }
    if (action === 'select') {
        await selectModel(d);
        return;
    }
    if (action === 'refresh') {
        await refreshModels(d);
        return;
    }
    if (action === 'remove') {
        await removeModelConnection(d);
        return;
    }
    const connections = await listModelConnections(deps.rpc);
    deps.assertCurrent();
    if(action === 'noauth') {
        const local=connections.filter(connection=>{if(connection.kind!=="ollama"||!connection.baseUrl)return false;const parsed=parseBaseUrl(connection.baseUrl);return parsed.ok&&parsed.value.loopback;});
        const selected=await ui.pick(local.map(connection=>({label:connection.label,description:connection.baseUrl??"",value:connection})),{title:"Keyless local Ollama",placeHolder:"Choose a local server; cloud and remote proxy authentication stays unchanged"});
        if(!selected)return;
        if(!await ui.confirm("Use this local Ollama server without an API key?",`Endpoint: ${selected.baseUrl}\nRemove this connection's stored credential and credential reference. Standard local Ollama needs no API key. Only do this if your local proxy does not require authentication.`,"Use without key"))return;
        const current=(await listModelConnections(deps.rpc)).find(connection=>connection.id===selected.id);
        deps.assertCurrent();
        if(JSON.stringify(current)!==JSON.stringify(selected))throw Error('Connection changed while confirming keyless access; reopen settings.');
        await deps.rpc.request("models.credentials.clear",{connectionId:selected.id});deps.assertCurrent();
        const {createdAt:_createdAt,...input}=selected;void _createdAt;
        await deps.rpc.request("models.connections.upsert",{connection:{...input,credentialRef:null}});deps.assertCurrent();
        await deps.vault.remove(selected.id);deps.assertCurrent();
        ui.info("Local Ollama now uses no API key. Private and cloud models may require separate Ollama sign-in.");
        if(selected.dataPolicy==='local_only')await browseLocalModels(d,{...selected,credentialRef:null},use);
        else ui.info('To download public models here, add a local-only connection using Connect local Ollama (no API key).');
        return;
    }
    if (action === 'key') {
        const selected = await ui.pick(connections.filter(c => c.kind !== 'fake').map(c => ({ label: c.label, value: c })), { title: 'Update API key', placeHolder: 'Connection whose credential should be replaced' });
        if (!selected)
            return;
        const secret = await ui.input({ title: 'Update API key', prompt: 'API key (saved securely for all projects in this VS Code profile)', password: true, validate: validateSecret });
        if (secret === undefined)
            return;
        const current = (await listModelConnections(deps.rpc)).find(c => c.id === selected.id);
        deps.assertCurrent();
        if (JSON.stringify(current) !== JSON.stringify(selected))
            throw Error('Connection changed while entering the key; reopen settings.');
        await deps.vault.save(selected.id, secret);
        deps.assertCurrent();
        if (!selected.credentialRef) {
            const { createdAt: _, ...input } = selected;
            void _;
            await deps.rpc.request('models.connections.upsert', { connection: { ...input, credentialRef: credentialRefFor(selected.id) } });
        }
        const connection = { ...selected, credentialRef: credentialRefFor(selected.id) };
        const provided = await deps.vault.provide(deps.rpc, connection);
        if (provided.status !== 'provided')
            throw Error('Key was saved but could not be provided; restart the runtime before retrying.');
        deps.assertCurrent();
        await use(await probeModelCatalog(deps.rpc, selected.id));
        return;
    }
    const local = connections.filter(c => c.kind === 'ollama' && c.dataPolicy === 'local_only');
    if (!local.length) {
        ui.warn('Add a local-only Ollama connection first. Start Ollama separately; this app does not execute model binaries or install a model server.');
        return;
    }
    const connection = await ui.pick(local.map(c => ({ label: c.label, description: c.baseUrl ?? '', value: c })), { title: 'Local Ollama model store', placeHolder: 'Choose the local server that will store the model' });
    if (!connection)
        return;
    if (action === 'browse') { await browseLocalModels(d, connection, use); return; }
    const model = await ui.input({ title: 'Local model name', prompt: action === 'pull' ? 'Ollama model name and optional tag (no URLs or cloud aliases)' : 'Name to create in your Ollama model store', validate: v => LocalModelName.safeParse(v).success ? undefined : 'Enter a local model name, such as model:tag.' });
    if (model === undefined)
        return;
    let request: ModelAssetRequest = { sessionId: deps.sessionId, connectionId: connection.id, operation: 'pull', model };
    if (action === 'import') {
        const path = await ui.input({ title: 'Local GGUF file', prompt: 'Absolute path to one regular .gguf file (up to 16 GiB; no symlinks). The file is copied into Ollama, not executed.' });
        if (path === undefined)
            return;
        request = { ...request, operation: 'import', path };
    }
    await runLocalAsset(d, connection, request, use);
}

async function runLocalAsset(deps: ModelSettingsDeps, connection: ModelConnection, request: ModelAssetRequest, use: (models: readonly ModelInfo[]) => Promise<void>): Promise<void> {
    const ui = deps.ui, action = request.operation, model = request.model;
    const prepared = await deps.rpc.request('modelAssets.prepare', request);
    let settled = false;
    try {
        deps.assertCurrent();
        const approved = await ui.confirm(`${action === 'pull' ? 'Download' : 'Import'} ${model}?`, `${prepared.message} ${action === 'import' ? `Read and upload ${request.operation === 'import' ? request.path : ''} (${prepared.fileBytes} bytes) to the prepared server and create this model.` : 'The prepared Ollama server will download model weights from its registry using its network policy.'} Ollama stores model files on disk and may replace this model name. Downloads may use many GiB of disk and bandwidth. The operation has a 20 minute deadline. No source edits or model inference. Cancellation may leave cached files. Request ${prepared.requestHash}.`, 'Approve');
        if (!approved) {
            await deps.rpc.request('modelAssets.cancel', { sessionId: deps.sessionId, id: prepared.id });
            settled = true;
            return;
        }
        deps.assertCurrent();
        let state = await deps.rpc.request('modelAssets.start', { sessionId: deps.sessionId, id: prepared.id, requestHash: prepared.requestHash });
        const run = async (signal: AbortSignal, report: (message: string) => void): Promise<ModelAssetState> => {
            for (let polls = 0; polls < 2400; polls++) {
                deps.assertCurrent();
                if (signal.aborted)
                    throw Error('Local model transfer cancelled; inspect Ollama for cached files.');
                report(state.message);
                if (state.phase !== 'running')
                    return state;
                await pause(500, undefined, { signal });
                state = await deps.rpc.request('modelAssets.status', { sessionId: deps.sessionId, id: prepared.id });
            }
            throw Error('Model transfer polling budget exhausted; no automatic retry.');
        };
        state = await (deps.progress ? deps.progress(run) : run(new AbortController().signal, () => { }));
        deps.assertCurrent();
        settled = true;
        if (state.phase !== 'succeeded') {
            ui.warn(state.message);
            return;
        }
        ui.info('Local model operation completed. Refreshing the model list.');
        await use(await probeModelCatalog(deps.rpc, connection.id));
    }
    finally {
        if (!settled)
            await deps.rpc.request('modelAssets.cancel', { sessionId: deps.sessionId, id: prepared.id }).catch(() => { });
    }
}

async function browseLocalModels(deps: ModelSettingsDeps, connection: ModelConnection, use: (models: readonly ModelInfo[]) => Promise<void>, knownModels?: readonly ModelInfo[]): Promise<void> {
    if (connection.kind !== 'ollama' || connection.dataPolicy !== 'local_only') throw Error('Local catalog requires a local-only Ollama connection.');
    const models = knownModels ?? await probeModelCatalog(deps.rpc, connection.id);
    deps.assertCurrent();
    const choice = await deps.ui.pick(localModelChoices(models, connection.id), { title: 'Local models', placeHolder: 'Use installed weights, or approve a model download into this Ollama server' });
    if (!choice) return;
    if (choice.action === 'use') {
        const found = models.find(m => m.modelId === choice.model);
        if (found) {
            deps.assertCurrent();
            await deps.setModel({ connectionId: connection.id, modelId: found.modelId }, null);
            deps.assertCurrent();
            deps.ui.info(`Selected ${found.displayName}. Ollama loads it when you send the next chat message; this action starts no inference.`);
        }
        return;
    }
    const model = choice.action === 'download' ? choice.model : await deps.ui.input({ title: 'Local model name', prompt: 'Ollama model name and optional tag', validate: value => LocalModelName.safeParse(value).success ? undefined : 'Enter a local model name and optional tag.' });
    if (model === undefined) return;
    await runLocalAsset(deps, connection, { sessionId: deps.sessionId, connectionId: connection.id, operation: 'pull', model }, use);
}
