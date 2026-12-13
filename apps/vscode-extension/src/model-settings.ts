import { stageModelChoices, type ModelStage } from "./model-stages.js";
/** Gear entry point. Secrets stay in native password prompts; webviews send no credentials or paths. */
import { setTimeout as pause } from 'node:timers/promises';
import { LocalModelName, type ModelAssetRequest, type ModelAssetState, type ModelBinding, type ModelRef, type ModelInfo } from '@agent-studio/contracts';
import { addModelConnection, removeModelConnection, refreshModels, selectModel, type ModelFlowDeps, type ModelUi } from './model-commands.js';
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
        { label: 'Add API key or local server', detail: 'Cloud API credentials, Ollama, LM Studio or another OpenAI-compatible endpoint.', value: 'add' },
        { label: 'Choose model for a stage', detail: 'Compare capabilities for planning, coding and review; applies to the next action.', value: 'stage' },
        { label: 'Assign models to orchestration tasks', detail: 'Choose a model for each task before reviewing a new immutable plan.', value: 'tasks' },
        { label: 'Select chat model', detail: 'Choose a configured real model for future messages.', value: 'select' },
        { label: 'Update API key', detail: 'Store a replacement key in VS Code SecretStorage.', value: 'key' },
        { label: 'Import local GGUF path', detail: 'Stream a selected local model file into your local Ollama store.', value: 'import' },
        { label: 'Download local model', detail: 'Ask your local Ollama server to download a named model.', value: 'pull' },
        { label: 'Refresh models', value: 'refresh' }, { label: 'Remove connection', value: 'remove' },
    ], { title: 'Agent Studio model settings', placeHolder: 'Configure the model used by chat' });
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
    if (action === 'add') {
        const added = await addModelConnection(d);
        deps.assertCurrent();
        if (added)
            await use(added.models);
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
        const connections = await deps.rpc.request('models.connections.list', {}), models = await deps.rpc.request('models.list', {});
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
    const connections = await deps.rpc.request('models.connections.list', {});
    deps.assertCurrent();
    if (action === 'key') {
        const selected = await ui.pick(connections.filter(c => c.kind !== 'fake').map(c => ({ label: c.label, value: c })), { title: 'Update API key', placeHolder: 'Connection whose credential should be replaced' });
        if (!selected)
            return;
        const secret = await ui.input({ title: 'Update API key', prompt: 'API key (stored only in VS Code SecretStorage)', password: true, validate: validateSecret });
        if (secret === undefined)
            return;
        const current = (await deps.rpc.request('models.connections.list', {})).find(c => c.id === selected.id);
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
        await use(await deps.rpc.request('models.probe', { connectionId: selected.id }));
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
    const prepared = await deps.rpc.request('modelAssets.prepare', request);
    let settled = false;
    try {
        deps.assertCurrent();
        const approved = await ui.confirm(`${action === 'pull' ? 'Download' : 'Import'} ${model}?`, `${action === 'import' ? `Read and upload ${request.operation === 'import' ? request.path : ''} (${prepared.fileBytes} bytes) to` : 'Ask'} ${connection.baseUrl} ${action === 'pull' ? 'to download model weights from its registry using the server’s network policy' : 'to create this model'}. Ollama stores model files on disk and may replace this model name. Downloads may use many GiB of disk and bandwidth. The operation has a 20 minute deadline. No source edits or model inference. Cancellation may leave cached files. Request ${prepared.requestHash}.`, 'Approve');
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
        await use(await deps.rpc.request('models.probe', { connectionId: connection.id }));
    }
    finally {
        if (!settled)
            await deps.rpc.request('modelAssets.cancel', { sessionId: deps.sessionId, id: prepared.id }).catch(() => { });
    }
}
