import { listModelConnections, listModelCatalog, probeModelCatalog } from "./model-catalog.js";
/**
 * Model connection and model selection flows (Stage 03, DESIGN §5, ADR 0012). Pure: no vscode import.
 * The VS Code quick pick / input box UI is injected as a ModelUi port; the E2E harness injects a scripted
 * port (scripted-model-ui.ts, ExtensionMode.Test only).
 *
 * Rules enforced here (the runtime enforces them again; the extension is not the security boundary):
 * - Remote (non-loopback) base URLs must be https; plain http is refused for anything but loopback.
 * - `local_only` is offered only for loopback URLs; Anthropic, Gemini and OpenRouter are always `cloud_allowed`.
 * - The billing class is explicit and shown everywhere; `local` is offered only for loopback URLs.
 * - Unknown cost is labelled "cost unknown" (never $0); unsupported/unknown capabilities are labelled as such.
 * - A fallback is only ever the user's explicit choice and never widens egress (local_only -> cloud_allowed).
 */
import type {
  BillingClass,
  CapabilityState,
  DataPolicy,
  ModelBinding,
  ModelConnection,
  ModelConnectionInput,
  ModelInfo,
  ModelRef,
  Pricing,
  ProviderKind,
} from "@agent-studio/contracts";
import { credentialRefFor, validateSecret, type CredentialVault } from "./credentials.js";
import { RpcRequestError, type RuntimeRequester } from "./rpc-client.js";
import { formatMicroUsd } from "./webview/messages.js";

export { formatMicroUsd };

// ---------------------------------------------------------------------------------------------------------
// UI port

export interface PickItem<T> {
  readonly label: string;
  readonly description?: string;
  readonly detail?: string;
  /** Separator rows carry no value and cannot be chosen. */
  readonly separator?: true;
  readonly value?: T;
}

export interface InputRequest {
  readonly title: string;
  readonly prompt: string;
  readonly value?: string;
  readonly placeHolder?: string;
  readonly password?: boolean;
  /** Returns an error message for invalid input, or undefined when acceptable. */
  readonly validate?: (value: string) => string | undefined;
}

export interface ModelUi {
  pick<T>(items: readonly PickItem<T>[], opts: { readonly title: string; readonly placeHolder: string }): Promise<T | undefined>;
  input(req: InputRequest): Promise<string | undefined>;
  confirm(message: string, detail: string, action: string): Promise<boolean>;
  info(message: string): void;
  warn(message: string): void;
}

// ---------------------------------------------------------------------------------------------------------
// Provider catalog and URL rules

export type UserProviderKind = Exclude<ProviderKind, "fake">;

export interface ProviderSpec {
  readonly kind: UserProviderKind;
  readonly name: string;
  /** Documented default base URL (provider docs); the user may change it. */
  readonly defaultBaseUrl: string;
  /** Always cloud: local_only is never offered, whatever the URL. */
  readonly cloudOnly: boolean;
  readonly docs: string;
}

export const PROVIDERS: readonly ProviderSpec[] = [
  { kind: "openai_compatible", name: "OpenAI-compatible", defaultBaseUrl: "https://api.openai.com/v1", cloudOnly: false, docs: "Any server implementing /models and /chat/completions (OpenAI, vLLM, LM Studio, llama.cpp server…)." },
  { kind: "ollama", name: "Ollama", defaultBaseUrl: "http://127.0.0.1:11434", cloudOnly: false, docs: "Local Ollama server (default port 11434)." },
  { kind: "anthropic", name: "Anthropic", defaultBaseUrl: "https://api.anthropic.com", cloudOnly: true, docs: "Anthropic Messages API (API key)." },
  { kind: "gemini", name: "Gemini", defaultBaseUrl: "https://generativelanguage.googleapis.com", cloudOnly: true, docs: "Google Gemini API (API key)." },
  { kind: "openrouter", name: "OpenRouter", defaultBaseUrl: "https://openrouter.ai/api/v1", cloudOnly: true, docs: "OpenRouter (API key)." },
];

export const KIND_NAMES: Readonly<Record<ProviderKind, string>> = {
  fake: "Fake (offline)",
  openai_compatible: "OpenAI-compatible",
  ollama: "Ollama",
  anthropic: "Anthropic",
  gemini: "Gemini",
  openrouter: "OpenRouter",
};

export function isLoopbackHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  if (h === "localhost" || h === "[::1]" || h === "::1") return true;
  const m = /^127\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  return !!m && m.slice(1).every((o) => Number(o) <= 255);
}

const HOST = /^[a-z0-9.-]+$|^\[[0-9a-f:]+\]$/;

export interface ParsedBaseUrl {
  readonly url: string;
  readonly host: string;
  readonly loopback: boolean;
}

/** Parses and checks a base URL. Returns an error message, or the normalized URL and its host. */
export function parseBaseUrl(raw: string): { ok: true; value: ParsedBaseUrl } | { ok: false; error: string } {
  const text = raw.trim();
  if (text.length === 0 || text.length > 2048) return { ok: false, error: "Enter an absolute http(s) URL (at most 2048 characters)." };
  let u: URL;
  try {
    u = new URL(text);
  } catch {
    return { ok: false, error: "Not a valid absolute URL." };
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return { ok: false, error: "Only http and https URLs are supported." };
  if (u.username || u.password) return { ok: false, error: "Do not put credentials in the URL; the API key is stored separately in VS Code's secret storage." };
  if (u.search || u.hash) return { ok: false, error: "The base URL must not contain a query string or fragment." };
  const host = u.hostname.toLowerCase();
  if (!HOST.test(host) || host.length > 253) return { ok: false, error: "Unsupported host name." };
  const loopback = isLoopbackHost(host);
  if (!loopback && u.protocol !== "https:") return { ok: false, error: `Remote endpoints must use https. Plain http is allowed only for loopback (127.0.0.1, localhost, [::1]); ${host} is not loopback.` };
  const url = u.toString().replace(/\/+$/, "");
  return { ok: true, value: { url, host, loopback } };
}

export function billingChoices(loopback: boolean): readonly BillingClass[] {
  return loopback ? ["local", "metered", "free_quota", "subscription", "unknown"] : ["metered", "free_quota", "subscription", "unknown"];
}

export function defaultBilling(kind: UserProviderKind, loopback: boolean): BillingClass {
  if (kind === "ollama") return loopback ? "local" : "unknown";
  return "metered";
}

export function dataPolicyChoices(spec: Pick<ProviderSpec, "cloudOnly">, loopback: boolean): readonly DataPolicy[] {
  return loopback && !spec.cloudOnly ? ["local_only", "cloud_allowed"] : ["cloud_allowed"];
}

export const BILLING_DESCRIPTIONS: Readonly<Record<BillingClass, string>> = {
  local: "Runs on this machine; no provider bill",
  metered: "Paid per token by an API account",
  free_quota: "Free tier with quotas; availability not guaranteed",
  subscription: "Covered by a subscription plan you are permitted to use",
  unknown: "Billing not known (never treated as free)",
};

/** Parses a user-entered USD-per-million-tokens price into integer micro-USD. */
export function parseUsdPerMTok(raw: string): number | undefined {
  const t = raw.trim();
  if (!/^\d{1,4}(\.\d{1,6})?$/.test(t)) return undefined;
  const [whole = "0", frac = ""] = t.split(".");
  const micro = Number(whole) * 1_000_000 + Number(frac.padEnd(6, "0"));
  return Number.isSafeInteger(micro) && micro <= 1_000_000_000 ? micro : undefined;
}

export function formatPricing(pricing: Pricing | null): string {
  return pricing ? `${formatMicroUsd(pricing.inputPerMTok)} in / ${formatMicroUsd(pricing.outputPerMTok)} out per 1M tokens` : "cost unknown";
}

// ---------------------------------------------------------------------------------------------------------
// Rendering of models (selectModel, status bar)

const CAP_LABELS: ReadonlyArray<[keyof Pick<ModelInfo["capabilities"], "streaming" | "toolCalling" | "structuredOutput">, string]> = [
  ["streaming", "streaming"],
  ["toolCalling", "tools"],
  ["structuredOutput", "structured output"],
];

/** "$(check) streaming", "$(circle-slash) tools: unsupported", "$(question) structured output: unknown (disabled)". */
export function capabilityBadge(name: string, state: CapabilityState): string {
  switch (state) {
    case "supported":
      return `$(check) ${name}`;
    case "unsupported":
      return `$(circle-slash) ${name}: unsupported`;
    case "unknown":
      return `$(question) ${name}: unknown (disabled)`;
  }
}

export function capabilityLine(caps: ModelInfo["capabilities"]): string {
  const parts = CAP_LABELS.map(([k, n]) => capabilityBadge(n, caps[k]));
  parts.push(caps.contextTokens ? `context ${caps.contextTokens.toLocaleString("en-US")} tokens` : "context unknown");
  return parts.join(" · ");
}

export function connectionSummary(c: Pick<ModelConnection, "billing" | "dataPolicy" | "pricing">): string {
  return `${c.billing} · ${c.dataPolicy} · ${formatPricing(c.pricing)}`;
}

export interface ModelChoice {
  readonly model: ModelRef;
  readonly connection: ModelConnection;
  readonly info: ModelInfo;
}

/** Quick pick rows: one separator per connection, then its models with billing, data policy, cost and capabilities. */
export function modelPickItems(models: readonly ModelInfo[], connections: readonly ModelConnection[], current: ModelBinding | null): PickItem<ModelChoice>[] {
  // Iterating connections means a model whose connection is unknown is never offered (fail closed).
  const items: PickItem<ModelChoice>[] = [];
  for (const connection of connections) {
    const own = models.filter((m) => m.connectionId === connection.id);
    if (own.length === 0) continue;
    items.push({ label: `${connection.label} (${KIND_NAMES[connection.kind]})`, separator: true });
    for (const info of own) {
      const isCurrent = current?.connectionId === info.connectionId && current.modelId === info.modelId;
      items.push({
        label: `${isCurrent ? "$(pass-filled) " : ""}${info.displayName}`,
        description: `${connectionSummary(connection)}${isCurrent ? " · current" : ""}`,
        detail: capabilityLine(info.capabilities),
        value: { model: { connectionId: info.connectionId, modelId: info.modelId }, connection, info },
      });
    }
  }
  return items;
}

/** A fallback may not widen egress: a local_only primary only falls back to another local_only connection. */
export function fallbackAllowed(primary: ModelConnection, candidate: ModelConnection): boolean {
  return !(primary.dataPolicy === "local_only" && candidate.dataPolicy !== "local_only");
}

export const MODEL_STATUS_ICON = "$(hubot)";

export function bindingLabel(binding: ModelBinding | null, connections: readonly ModelConnection[] = [], models: readonly ModelInfo[] = []): string {
  if (!binding) return "No model configured";
  if(binding.providerKind==="fake")return "Fake model (test fixture)";
  const info = models.find((m) => m.connectionId === binding.connectionId && m.modelId === binding.modelId);
  const conn = connections.find((c) => c.id === binding.connectionId);
  const name = info?.displayName ?? binding.modelId;
  return (conn ? `${name} (${conn.label})` : name).slice(0, 128);
}

export function modelStatusText(binding: ModelBinding | null, models: readonly ModelInfo[] = []): string {
  if (!binding) return `${MODEL_STATUS_ICON} Configure model`;
  const info = models.find((m) => m.connectionId === binding.connectionId && m.modelId === binding.modelId);
  const name = binding.providerKind === "fake" ? "Fake model" : (info?.displayName ?? binding.modelId);
  return `${MODEL_STATUS_ICON} ${name.slice(0, 48)} · ${binding.billing}`;
}

export function modelStatusTooltip(binding: ModelBinding | null, connections: readonly ModelConnection[] = []): string {
  if (!binding) return "Agent Studio: select a configured real API or local model. Chat is disabled until setup is complete.";
  const conn = connections.find((c) => c.id === binding.connectionId);
  const fb = binding.fallback ? `explicit fallback ${binding.fallback.modelId}` : "no fallback (failures are surfaced)";
  return `Agent Studio model: ${binding.modelId} via ${KIND_NAMES[binding.providerKind]}${conn ? ` "${conn.label}"` : ""}. Billing ${binding.billing}, data ${binding.dataPolicy}, ${conn ? formatPricing(conn.pricing) : "cost unknown"}; ${fb}. Click to select a model.`;
}

// ---------------------------------------------------------------------------------------------------------
// Flows

export interface ModelFlowDeps {
  readonly rpc: RuntimeRequester;
  readonly vault: CredentialVault;
  readonly ui: ModelUi;
  readonly newId: () => string;
  readonly log: (level: "debug" | "info" | "warn" | "error", message: string) => void;
}

export interface AddConnectionResult {
  readonly connection: ModelConnection;
  readonly models: readonly ModelInfo[];
  readonly credential: "provided" | "none" | "failed";
  readonly probeError?: string;
}

function errorText(e: unknown): string {
  return e instanceof RpcRequestError ? `${e.code}: ${e.message}` : e instanceof Error ? e.message : String(e);
}

/**
 * Add a connection: kind → label → base URL → allowlist confirmation → billing → data policy → pricing →
 * API key for providers requiring it. Local Ollama never prompts for a key. Then upsert and probe. Returns undefined when the user cancels at any step.
 */
export async function addModelConnection(deps: ModelFlowDeps, selectedKind?: UserProviderKind, options: {localOllama?:boolean} = {}): Promise<AddConnectionResult | undefined> {
  const { ui } = deps;
  const title = "Add model connection";
  const spec = selectedKind === undefined ? await ui.pick(PROVIDERS.map((p) => ({ label: p.name, description: p.defaultBaseUrl, detail: p.docs, value: p })), { title, placeHolder: "Provider kind" }) : PROVIDERS.find(p=>p.kind===selectedKind);
  if (!spec) return undefined;

  const label = await ui.input({
    title, prompt: "A name for this connection (shown in the model picker).", value: spec.name,
    validate: (v) => (v.trim().length === 0 ? "Enter a name." : v.trim().length > 128 ? "At most 128 characters." : undefined),
  });
  if (label === undefined) return undefined;

  const rawUrl = await ui.input({
    title, prompt: `Base URL. Default for ${spec.name}: ${spec.defaultBaseUrl}. Remote endpoints must use https; http is allowed only for loopback.`,
    value: spec.defaultBaseUrl, placeHolder: spec.defaultBaseUrl,
    validate: (v) => {
      const r = parseBaseUrl(v);
      return r.ok ? options.localOllama && !r.value.loopback ? "Choose a loopback URL for local Ollama (for example http://127.0.0.1:11434)." : undefined : r.error;
    },
  });
  if (rawUrl === undefined) return undefined;
  const parsed = parseBaseUrl(rawUrl);
  if (!parsed.ok) throw new Error(parsed.error); // defense in depth; the UI already validated
  const { url, host, loopback } = parsed.value;
  if(options.localOllama && (spec.kind!=="ollama" || !loopback))throw new Error("Keyless local Ollama setup requires a loopback Ollama endpoint.");
  const allowedHosts = [host];

  const hostsOk = await ui.confirm(
    `Allow this connection to contact only: ${allowedHosts.join(", ")}?`,
    `Egress allowlist for "${label.trim()}": ${allowedHosts.join(", ")}. The runtime refuses any other host, including redirects, and never sends the API key elsewhere.${loopback ? " This is a loopback address (this machine)." : " This is a remote host; https is required."}`,
    "Allow",
  );
  if (!hostsOk) return undefined;

  const billingOptions = billingChoices(loopback);
  const defBilling = defaultBilling(spec.kind, loopback);
  const ordered = [defBilling, ...billingOptions.filter((b) => b !== defBilling)];
  const billing = options.localOllama ? "local" as const : await ui.pick(ordered.map((b) => ({ label: b, description: b === defBilling ? "default" : "", detail: BILLING_DESCRIPTIONS[b], value: b })), { title, placeHolder: "Billing class (shown on every run)" });
  if (!billing) return undefined;

  const policies = dataPolicyChoices(spec, loopback);
  let dataPolicy: DataPolicy | undefined;
  if(options.localOllama){dataPolicy="local_only";}
  else if (policies.length === 1) {
    dataPolicy = "cloud_allowed";
  } else {
    dataPolicy = await ui.pick(policies.map((p) => ({
      label: p,
      detail: p === "local_only" ? "Prompts stay on this machine; a fallback can never send them to the cloud." : "Prompts may be sent to remote services (only via explicitly chosen connections).",
      value: p,
    })), { title, placeHolder: "Data policy" });
    if (!dataPolicy) return undefined;
  }

  const wantsPricing = options.localOllama ? false : await ui.pick<boolean>([
    { label: "No pricing", detail: "Cost is shown as \"cost unknown\" (never $0).", value: false },
    { label: "Enter prices", detail: "USD per million input and output tokens, used to compute per-run cost.", value: true },
  ], { title, placeHolder: "Pricing (optional)" });
  if (wantsPricing === undefined) return undefined;
  let pricing: Pricing | null = null;
  if (wantsPricing) {
    const priceInput = (which: string) => ui.input({ title, prompt: `USD per 1M ${which} tokens (e.g. 2.5)`, validate: (v) => (parseUsdPerMTok(v) === undefined ? "Enter a number between 0 and 1000 with at most 6 decimals." : undefined) });
    const inp = await priceInput("input");
    if (inp === undefined) return undefined;
    const outp = await priceInput("output");
    if (outp === undefined) return undefined;
    const inputPerMTok = parseUsdPerMTok(inp);
    const outputPerMTok = parseUsdPerMTok(outp);
    if (inputPerMTok === undefined || outputPerMTok === undefined) throw new Error("Invalid price.");
    pricing = { inputPerMTok, outputPerMTok };
  }

  const keyOptional = loopback;
  const secret = spec.kind === "ollama" && loopback ? "" : await ui.input({
    title, password: true,
    prompt: keyOptional
      ? "API key (stored in VS Code secret storage). Leave empty for a local endpoint that needs no key."
      : "API key (saved securely for all projects in this VS Code profile; never stored in project files or logs).",
    validate: (v) => (v.length === 0 && keyOptional ? undefined : validateSecret(v)),
  });
  if (secret === undefined) return undefined;
  if (secret.length > 0 && validateSecret(secret) !== undefined) throw new Error("Invalid API key.");

  const id = deps.newId();
  const hasKey = secret.length > 0;
  const input: ModelConnectionInput = {
    id, kind: spec.kind, label: label.trim(), baseUrl: url, allowedHosts, billing, dataPolicy,
    credentialRef: hasKey ? credentialRefFor(id) : null, pricing,
  };
  if (hasKey) await deps.vault.save(id, secret);
  let connection: ModelConnection;
  try {
    connection = await deps.rpc.request("models.connections.upsert", { connection: input });
  } catch (e) {
    // A connection that certainly was not created must not leave an orphaned key. With an unknown outcome the
    // connection may exist, so its key is kept (removing the connection deletes it).
    if (hasKey && !(e instanceof RpcRequestError && e.code === "UNKNOWN_OUTCOME")) await deps.vault.remove(id);
    throw e;
  }
  deps.log("info", `model connection added: ${connection.id} (${connection.kind}, ${connection.billing}, ${connection.dataPolicy}, hosts ${connection.allowedHosts.join(",")})`);

  let credential: AddConnectionResult["credential"] = "none";
  if (hasKey) {
    const r = await deps.vault.provide(deps.rpc, connection);
    credential = r.status === "provided" ? "provided" : "failed";
    if (credential === "failed") ui.warn(`The API key for "${connection.label}" could not be handed to the runtime. Run "Agent Studio: Restart Runtime" to retry.`);
  }
  try {
    const models = await probeModelCatalog(deps.rpc, connection.id);
    ui.info(`Connection "${connection.label}" added: ${models.length} model(s) found. Billing ${connection.billing}, data ${connection.dataPolicy}, ${formatPricing(connection.pricing)}.`);
    return { connection, models, credential };
  } catch (e) {
    const probeError = errorText(e);
    deps.log("warn", `probe of ${connection.id} failed: ${probeError}`);
    ui.warn(`Connection "${connection.label}" was added, but listing its models failed: ${probeError}. Use "Agent Studio: Refresh Models" to retry.`);
    return { connection, models: [], credential, probeError };
  }
}

export async function removeModelConnection(deps: ModelFlowDeps): Promise<ModelConnection | undefined> {
  const connections = (await listModelConnections(deps.rpc)).filter((c) => c.kind !== "fake");
  if (connections.length === 0) {
    deps.ui.info("There are no model connections to remove.");
    return undefined;
  }
  const pick = await deps.ui.pick(connections.map((c) => ({ label: c.label, description: `${KIND_NAMES[c.kind]} · ${c.baseUrl ?? ""}`, detail: connectionSummary(c), value: c })), { title: "Remove model connection", placeHolder: "Connection to remove" });
  if (!pick) return undefined;
  const ok = await deps.ui.confirm(`Remove model connection "${pick.label}"?`, "Saved API connections and keys are removed across projects. A project-local keyless connection is removed only here. Bound sessions need another model.", "Remove");
  if (!ok) return undefined;
  try {
    await deps.rpc.request("models.credentials.clear", { connectionId: pick.id });
  } catch (e) {
    deps.log("warn", `credential clear for ${pick.id} failed: ${e instanceof RpcRequestError ? e.code : "INTERNAL"}`);
  }
  await deps.rpc.request("models.connections.remove", { connectionId: pick.id });
  await deps.vault.remove(pick.id);
  deps.log("info", `model connection removed: ${pick.id}`);
  return pick;
}

export interface SelectModelDeps extends ModelFlowDeps {
  readonly assertCurrent: () => void;
  readonly sessionId: string;
  readonly current: ModelBinding | null;
  readonly setModel: (model: ModelRef, fallback: ModelRef | null) => Promise<ModelBinding>;
}

export const NO_FALLBACK_LABEL = "No fallback";

export async function selectModel(deps: SelectModelDeps): Promise<ModelBinding | undefined> {
  deps.assertCurrent();
  const [connections, models] = await Promise.all([listModelConnections(deps.rpc), listModelCatalog(deps.rpc)]);
  deps.assertCurrent();
  const items = modelPickItems(models, connections, deps.current);
  if (!items.some((i) => i.value)) {
    deps.ui.info("No models are available. Add a connection or run \"Agent Studio: Refresh Models\".");
    return undefined;
  }
  let choice = await deps.ui.pick(items, { title: "Select model", placeHolder: "Applies to the next run; a running response keeps its model." });
  deps.assertCurrent();
  if (!choice) return undefined;
  if(choice.connection.kind==="gemini"&&choice.info.capabilities.streaming==="unsupported"){
    const refresh=await deps.ui.confirm("Refresh Gemini capabilities?","This cached result may come from an older build. Refresh lists models using this connection; it does not send a chat message.","Refresh models");
    deps.assertCurrent();if(!refresh)return undefined;
    const refreshed=await probeModelCatalog(deps.rpc,choice.connection.id);deps.assertCurrent();
    const info=refreshed.find(row=>row.modelId===choice!.model.modelId);
    if(!info)throw new Error("Selected model is no longer listed. Open Change model again.");
    choice={...choice,info};
  }
  // Unknown is normal: OpenAI-compatible and Ollama listings do not report streaming. Unsupported models are refused by the runtime.
  if (choice.info.capabilities.streaming === "unsupported") { deps.ui.info(`${choice.info.displayName} cannot stream responses, so it cannot be used for chat. Choose another model.`); return undefined; }

  const candidates = items.filter((i): i is PickItem<ModelChoice> & { value: ModelChoice } =>
    !!i.value && !(i.value.model.connectionId === choice.model.connectionId && i.value.model.modelId === choice.model.modelId) && fallbackAllowed(choice.connection, i.value.connection));
  const excluded = items.filter((i) => i.value && !fallbackAllowed(choice.connection, i.value.connection)).length;
  const fallbackItems: PickItem<ModelChoice | null>[] = [
    { label: NO_FALLBACK_LABEL, description: "recommended", detail: "If the model fails, the error is shown; nothing is rerouted.", value: null },
    ...candidates.map((c) => ({ label: c.label.replace(/^\$\(pass-filled\) /, ""), description: c.description ?? "", detail: `Fallback via ${c.value.connection.label}. ${c.detail ?? ""}`, value: c.value })),
  ];
  const fallback = await deps.ui.pick(fallbackItems, {
    title: "Fallback model (optional)",
    placeHolder: excluded > 0 ? `Used only if ${choice.info.displayName} fails before producing output. Cloud models are not offered for a local_only connection.` : `Used only if ${choice.info.displayName} fails before producing output.`,
  });
  deps.assertCurrent();
  if (fallback === undefined) return undefined;
  const binding = await deps.setModel(choice.model, fallback ? fallback.model : null);
  deps.assertCurrent();
  deps.log("info", `session ${deps.sessionId} model set to ${binding.modelId} (${binding.providerKind}, ${binding.billing}, ${binding.dataPolicy}, fallback ${binding.fallback ? binding.fallback.modelId : "none"})`);
  return binding;
}

export interface RefreshResult {
  readonly connectionId: string;
  readonly models: number | null;
  readonly error?: string;
}

export async function refreshModels(deps: ModelFlowDeps): Promise<RefreshResult[]> {
  const connections = await listModelConnections(deps.rpc);
  const out: RefreshResult[] = [];
  for (const c of connections) {
    try {
      const models = await probeModelCatalog(deps.rpc, c.id);
      out.push({ connectionId: c.id, models: models.length });
    } catch (e) {
      out.push({ connectionId: c.id, models: null, error: errorText(e) });
    }
  }
  const failed = out.filter((r) => r.error);
  if (failed.length) deps.ui.warn(`Refreshing models failed for ${failed.length} connection(s): ${failed.map((f) => `${connections.find((c) => c.id === f.connectionId)?.label ?? f.connectionId}: ${f.error}`).join("; ")}`);
  else deps.ui.info(`Models refreshed for ${out.length} connection(s).`);
  return out;
}
