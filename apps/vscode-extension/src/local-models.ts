/** Download suggestions only, never installed-model discovery or a second provider registry. */
import type { ModelInfo } from "@agent-studio/contracts";
import type { PickItem } from "./model-commands.js";
export type LocalModelChoice = { action: "use" | "download"; model: string } | { action: "custom" };
const examples = [
  ["qwen2.5-coder:1.5b", "Code-focused · 1.5B parameters"],
  ["qwen2.5-coder:3b", "Code-focused · 3B parameters"],
  ["llama3.2:3b", "General chat · 3B parameters"],
  ["gemma3:1b", "General chat · 1B parameters"],
] as const;
export function localModelChoices(models: readonly ModelInfo[], connectionId: string): PickItem<LocalModelChoice>[] {
  const installed=models.filter(m=>m.connectionId===connectionId),ids=new Set(installed.map(m=>m.modelId));
  return [
    ...installed.map(m=>({label:`Use ${m.modelId}`,description:"Installed on this server",detail:m.displayName,value:{action:"use" as const,model:m.modelId}})),
    ...examples.filter(([model])=>!ids.has(model)).map(([model,description])=>({label:`Download ${model}`,description,detail:`Catalog suggestion, not installed. Review license, download size and hardware needs: https://ollama.com/library/${model}. No measured quality ranking.`,value:{action:"download" as const,model}})),
    {label:"Enter another Ollama model name",description:"Custom model/tag",value:{action:"custom"}},
  ];
}
