/** Capability comparison is a selection aid, not a model-quality benchmark or execution authority. */
import type { ModelConnection, ModelInfo, ModelRef } from '@agent-studio/contracts';
import { connectionSummary, type ModelChoice, type PickItem, type ModelUi } from './model-commands.js';
export type ModelStage = 'chat' | 'planning' | 'coding' | 'review';
export function stageModelChoices(stage: ModelStage, models: readonly ModelInfo[], connections: readonly ModelConnection[]): PickItem<ModelChoice>[] {
    const choices = models.flatMap(info => { const connection = connections.find(c => c.id === info.connectionId); if (!connection || connection.kind === 'fake' || info.capabilities.streaming === 'unsupported')
        return []; return [{ model: { connectionId: info.connectionId, modelId: info.modelId }, info, connection }]; });
    const score = (m: ModelChoice) => (m.info.capabilities.streaming === 'supported' ? 2 : 0) + (stage !== 'chat' && m.info.capabilities.structuredOutput === 'supported' ? 2 : 0);
    return choices.sort((a, b) => score(b) - score(a) || a.info.displayName.localeCompare(b.info.displayName)).map(choice => ({ label: choice.info.displayName, description: connectionSummary(choice.connection), detail: `${stage}: streaming ${choice.info.capabilities.streaming}; structured output ${choice.info.capabilities.structuredOutput}; context ${choice.info.capabilities.contextTokens ?? 'unknown'}; max output ${choice.info.capabilities.maxOutputTokens ?? 'unknown'}. Capability hints only; no measured quality ranking.`, value: choice }));
}
export async function assignTaskModels(tasks: {
    id: string;
    role: string;
    models: ModelRef[];
}[], models: readonly ModelInfo[], connections: readonly ModelConnection[], ui: ModelUi, assertCurrent: () => void): Promise<boolean> {
    for (const task of tasks) {
        assertCurrent();
        const stage = task.role === 'judge' ? 'review' : task.role === 'reader' ? 'planning' : 'coding';
        const chosen = await ui.pick(stageModelChoices(stage, models, connections), { title: `Model for task ${task.id} (${task.role})`, placeHolder: 'Choose this stage model; capability hints are not a quality guarantee' });
        assertCurrent();
        if (!chosen)
            return false;
        task.models = [chosen.model];
    }
    return true;
}
