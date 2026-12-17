/** Exact values as people read them: real lines, real letters, and nothing invisible. Pure: no vscode import. */

/** Invisible characters become ⟦U+XXXX⟧. A real ⟦ is marked as well, so typed text can never look like a marker. */
export function visible(text: string): string {
  return text.replace(/[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]|(?! )\p{Zs}|⟦/gu, char => char === "\t" ? "\t" : `⟦U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}⟧`);
}

/** Free text inside an approval: later lines are barred, so they cannot pass for the dialog's own fields. */
export function readableText(text: string): string { return text.split("\n").map(visible).join("\n  │ "); }

/** Every line carries a number and a bar, so code can never pass for the dialog's own fields. */
export function codeBlock(text: string): string {
  const lines = text.split("\n"), ended = lines.length > 1 && lines.at(-1) === "";
  if (ended) lines.pop();
  const width = String(lines.length).length;
  return lines.map((line, i) => `${String(i + 1).padStart(width)} │ ${visible(line)}`).join("\n") + (ended ? "" : "\n(no line break at the end)");
}

/** One field per line; multi-line strings become numbered code. Values are complete, never shortened. */
export function readableValue(value: unknown, path = ""): string {
  const name = path || "value";
  if (typeof value === "string") return value.includes("\n") ? `${name} (${value.length} characters):\n${codeBlock(value)}` : `${name}: ${visible(JSON.stringify(value))}`;
  if (value === null || typeof value !== "object") return `${name}: ${JSON.stringify(value)}`;
  const entries: [string, unknown][] = Array.isArray(value) ? value.map((item, i) => [`${path}[${i + 1}]`, item])
    : Object.entries(value).map(([key, item]) => { const label = /^[A-Za-z_][\w-]*$/.test(key) ? key : visible(JSON.stringify(key)); return [path ? `${path}.${label}` : label, item]; });
  if (!entries.length) return `${name}: ${Array.isArray(value) ? "[]" : "{}"}`;
  return entries.map(([key, item]) => readableValue(item, key)).join("\n");
}
