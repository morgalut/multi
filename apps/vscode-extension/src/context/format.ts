import type { EventPayload } from "@agent-studio/contracts";
/** Plain text metadata only. Source, query and required-body text never enter the activity log. */
export function contextNotice(p: EventPayload, redact: (text:string)=>string = text=>text): string | undefined {
  const raw = formatContextNotice(p);
  const text = raw === undefined ? undefined : redact(raw);
  return text && text.length > 4000 ? text.slice(0, 3850) + "\nSummary shortened; full metadata remains in the durable context event." : text;
}
function formatContextNotice(p: EventPayload): string | undefined {
  switch (p.kind) {
    case "harness.compatibility_checked": return `External harness ${p.harness}: disabled. Reference: ${p.referenceProtocol}. Required checks: ${p.reasons.join(", ")}. Account access and model dispatch are unavailable through this integration.`;
    case "context.chat_refused": return `Project context chat refused: ${p.code}. No context was sent. Preview and approve current files before trying again.`;
    case "context.chat_prepared":
    case "context.dispatch_prepared": return [`Context ${p.status === "ready" ? "prepared for model request" : "blocked before model request"}: ${p.purpose} → ${p.model.modelId} (${p.model.dataPolicy}); ${p.inputBytes}/${p.maxInputBytes} UTF-8 bytes; output reserve ${p.outputTokens} tokens; model capacity ${p.modelContextTokens ?? "unknown"}.`, `Retained whole: ${p.components.join(", ")}. Files: ${p.files.length}. No context was silently truncated.`, ...p.files.slice(0, 6).map(f => `${f.path}:${f.startLine + 1}–${f.endLine + 1} [${f.contentHash.slice(0, 12)}]`), ...(p.files.length > 6 ? [`${p.files.length - 6} further file citations retained in the durable event.`] : []), `Context fingerprint ${p.messagesDigest.slice(0, 12)}; request ${p.inferenceId}. ${p.status === "ready" ? "See the model outcome for execution status." : "Reduce required scope or increase the explicit budget."}`].join("\n");
    case "context.prepared": return `Context ${p.reusedSnapshot ? "reused" : "captured"}: ${p.paths.length} selected files; ${p.cacheHits} cached reads, ${p.coalescedReads} shared pending reads, ${p.sourceLoads} native reads. Snapshot ${p.snapshotDigest.slice(0, 12)}; model ${p.model.modelId} (${p.model.dataPolicy}). Files: ${p.paths.join(", ")}. Stored locally; no inference dispatched.`;
    case "context.indexed": return `Context indexed: ${p.fileCount} files, ${p.evidenceCount} immutable evidence records.`;
    case "context.queried": return `Context search: ${p.itemCount} matches in snapshot ${p.snapshotId}; query fingerprint ${p.queryDigest.slice(0, 12)}. Search results are evidence only.`;
    case "context.cache_cleared": return `Context read cache cleared: ${p.invalidatedReads} entries. Durable snapshots remain in local session storage.`;
    case "context.refused": return `Context ${p.operation.split(".")[1]} stopped: ${p.code}. ${p.code === "BUDGET_EXCEEDED" ? "Required context cannot be silently truncated; narrow scope or increase the explicit budget." : p.code === "STALE_BASE" ? "Source, model or policy changed, or the workspace snapshot is unavailable; restore a supported clean base and capture context again." : "Inspect the current context scope and runtime error before retrying."}`;
    case "context.packed": {
      const included = p.decisions.filter(d => d.status === "included"), omitted = p.decisions.filter(d => d.status === "omitted");
      const rows = p.decisions.slice(0, 6).map(d => `${d.status === "included" ? "Included" : "Omitted"} ${d.path}:${d.startLine + 1}–${d.endLine + 1} (${d.reason})`);
      return [`Context preview ${p.packDigest.slice(0, 12)} for ${p.model.modelId}: ${p.inputBytes} UTF-8 bytes / ${p.budget.maxBytes} byte limit; conservative estimate ${p.estimatedInputTokens} tokens, context cap ${p.budget.maxContextTokens}, output reserve ${p.budget.reservedOutputTokens}, system reserve ${p.budget.reservedSystemTokens}.`, `Required items retained whole: ${p.requiredIds.length ? p.requiredIds.join(", ") : "none supplied"}. Evidence: ${included.length} included; ${omitted.length} omitted.`, ...rows, ...(p.decisions.length > 6 ? [`${p.decisions.length - 6} more decisions in Preview Context.`] : []), "Preview only; no model request or source edits were made."].join("\n");
    }
    default: return undefined;
  }
}
