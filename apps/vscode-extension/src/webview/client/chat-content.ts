/** Text-only segmentation: no HTML, URL activation, evaluation or code execution. */
export type ChatContentBlock = { kind: "text"; text: string } | { kind: "code"; text: string; language: string };
export function splitChatContent(text: string): ChatContentBlock[] {
  const blocks: ChatContentBlock[] = [];
  let pending = "", fence = "", language = "";
  for (const line of text.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
    const marker = /^( {0,3})(`{3,}|~{3,})([^\n]*)\n?$/.exec(line);
    if (!fence && marker && !marker[3]!.includes("`")) {
      if (pending) blocks.push({ kind: "text", text: pending });
      pending = ""; fence = marker[2]!;
      language = marker[3]!.trim().slice(0, 40) || "text";
    } else if (fence && marker && marker[2]![0] === fence[0] && marker[2]!.length >= fence.length && !marker[3]!.trim()) {
      blocks.push({ kind: "code", text: pending, language });
      pending = ""; fence = "";
    } else pending += line;
  }
  if (fence) blocks.push({ kind: "code", text: pending, language });
  else if (pending) blocks.push({ kind: "text", text: pending });
  return blocks;
}
