import { expect, it } from "vitest";
import { localModelChoices } from "../../src/local-models.js";
import { LocalModelName, type ModelInfo } from "@agent-studio/contracts";
it("offers known downloadable local tags and custom names without treating catalog entries as installed",()=>{
  const choices=localModelChoices([],"local");const downloads=choices.flatMap(c=>c.value?.action==="download"?[c.value.model]:[]);
  expect(downloads).toContain("qwen2.5-coder:1.5b");expect(downloads.every(m=>LocalModelName.safeParse(m).success)).toBe(true);
  expect(choices.some(c=>c.value?.action==="custom")).toBe(true);expect(choices.some(c=>c.value?.action==="use")).toBe(false);
});
it("scopes installed choices to the selected server and avoids offering an installed catalog tag as a download",()=>{
  const models=[{connectionId:"local",modelId:"qwen2.5-coder:1.5b",displayName:"Installed coder"},{connectionId:"another",modelId:"other",displayName:"Other server"}] as ModelInfo[];
  const choices=localModelChoices(models,"local");expect(choices.some(c=>c.value?.action==="use"&&c.value.model==="qwen2.5-coder:1.5b")).toBe(true);
  expect(choices.some(c=>c.value?.action==="download"&&c.value.model==="qwen2.5-coder:1.5b")).toBe(false);expect(JSON.stringify(choices)).not.toContain("Other server");
});
