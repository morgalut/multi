import { it, expect } from 'vitest';
import type { ModelConnection, ModelInfo } from '@agent-studio/contracts';
import { stageModelChoices, assignTaskModels } from '../../src/model-stages.js';
import { ScriptedModelUi } from '../../src/scripted-model-ui.js';
it('compares real stage candidates using known capabilities without treating unknown as supported', () => {
    const c = { id: 'local', kind: 'ollama', billing: 'local', dataPolicy: 'local_only', pricing: null } as ModelConnection;
    const model = (id: string, structuredOutput: 'unknown' | 'supported'): ModelInfo => ({ connectionId: c.id, modelId: id, displayName: id, capabilities: { streaming: 'supported', structuredOutput, toolCalling: 'unknown', cancellation: 'unknown', contextTokens: null, maxOutputTokens: null }, capabilityVersion: 'a'.repeat(64), probedAt: '2026-12-13T00:00:00.000Z' });
    const rows = stageModelChoices('planning', [model('unknown', 'unknown'), model('known', 'supported')], [c]);
    expect(rows.map(r => r.value?.model.modelId)).toEqual(['known', 'unknown']);
    expect(rows[1]?.detail).toContain('structured output unknown');
    expect(rows[0]?.detail).toContain('no measured quality ranking');
    expect(stageModelChoices('review', [model('fake', 'supported')], [{ ...c, kind: 'fake' }])).toEqual([]);
});
it('assigns an explicitly selected real model independently to each orchestration stage', async () => {
    const c = { id: 'local', kind: 'ollama', billing: 'local', dataPolicy: 'local_only', pricing: null } as ModelConnection;
    const make = (id: string): ModelInfo => ({ connectionId: c.id, modelId: id, displayName: id, capabilities: { streaming: 'supported', structuredOutput: 'supported', toolCalling: 'unknown', cancellation: 'unknown', contextTokens: 8192, maxOutputTokens: 2048 }, capabilityVersion: 'a'.repeat(64), probedAt: '2026-12-13T00:00:00.000Z' });
    const ui = new ScriptedModelUi();
    ui.enqueue(['writer-model', 'judge-model']);
    const tasks = [{ id: 'write', role: 'writer', models: [] }, { id: 'judge', role: 'judge', models: [] }];
    expect(await assignTaskModels(tasks, [make('writer-model'), make('judge-model')], [c], ui, () => { })).toBe(true);
    expect(tasks.map(t => t.models)).toEqual([[{ connectionId: 'local', modelId: 'writer-model' }], [{ connectionId: 'local', modelId: 'judge-model' }]]);
});
