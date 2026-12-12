import * as vscode from "vscode";
import type { McpServerConfig, McpServerStatus, McpToolInfo, McpResult } from "@agent-studio/contracts";
import type { RuntimeRequester } from "./rpc-client.js";

type Row = { kind: "server"; server: McpServerConfig; status: McpServerStatus | undefined }
  | { kind: "tool"; tool: McpToolInfo }
  | { kind: "resource"; resource: McpResult<"mcp.resources.list">[number] }
  | { kind: "prompt"; prompt: McpResult<"mcp.prompts.list">[number] };

/** Server descriptions and annotations remain plain text, never Markdown commands or HTML. */
export class McpTree implements vscode.TreeDataProvider<Row>, vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<Row | undefined>();
  readonly onDidChangeTreeData = this.changed.event;
  private servers: McpServerConfig[] = [];
  private statuses: McpServerStatus[] = [];
  private tools: McpToolInfo[] = [];
  private resources: McpResult<"mcp.resources.list"> = [];
  private prompts: McpResult<"mcp.prompts.list"> = [];
  private generation = 0;
  constructor(private readonly rpc: () => RuntimeRequester | undefined) {}
  async refresh(): Promise<void> {
    const gen = ++this.generation; const rpc = this.rpc();
    if (!rpc) { this.servers = []; this.statuses = []; this.tools = []; this.resources = []; this.prompts = []; this.changed.fire(undefined); return; }
    try {
      const [servers, statuses, tools, resources, prompts] = await Promise.all([
        rpc.request("mcp.servers.list", {}), rpc.request("mcp.status.list", {}), rpc.request("mcp.tools.list", { serverId: null }), rpc.request("mcp.resources.list", { serverId: null }), rpc.request("mcp.prompts.list", { serverId: null }),
      ]);
      if (gen !== this.generation || rpc !== this.rpc()) return;
      this.servers = servers; this.statuses = statuses; this.tools = tools; this.resources = resources; this.prompts = prompts;
    } catch { if (gen !== this.generation) return; this.servers = []; this.statuses = []; this.tools = []; this.resources = []; this.prompts = []; }
    this.changed.fire(undefined);
  }
  getChildren(row?: Row): Row[] {
    if (!row) return this.servers.map(server => ({ kind: "server", server, status: this.statuses.find(s => s.serverId === server.id) }));
    if (row.kind !== "server") return [];
    return [
      ...this.tools.filter(t => t.serverId === row.server.id).map(tool => ({ kind: "tool" as const, tool })),
      ...this.resources.filter(r => r.serverId === row.server.id).map(resource => ({ kind: "resource" as const, resource })),
      ...this.prompts.filter(p => p.serverId === row.server.id).map(prompt => ({ kind: "prompt" as const, prompt })),
    ];
  }
  getTreeItem(row: Row): vscode.TreeItem {
    if (row.kind === "server") {
      const item = new vscode.TreeItem(row.server.label, vscode.TreeItemCollapsibleState.Collapsed);
      item.id = row.server.id;
      item.description = `${row.server.transport.kind} · ${row.server.enabled ? row.status?.state ?? "disconnected" : "disabled"}`;
      item.tooltip = `${row.server.name}\n${row.server.transport.kind === "http" ? row.server.transport.url : JSON.stringify(row.server.transport.argv)}\n${row.status?.lastError ?? ""}`;
      item.iconPath = new vscode.ThemeIcon("server");
      return item;
    }
    if (row.kind === "resource" || row.kind === "prompt") {
      const item = new vscode.TreeItem(row.kind === "resource" ? row.resource.name : row.prompt.name);
      item.description = row.kind;
      item.tooltip = row.kind === "resource" ? row.resource.uri : row.prompt.description;
      item.iconPath = new vscode.ThemeIcon(row.kind === "resource" ? "file" : "comment");
      return item;
    }
    const item = new vscode.TreeItem(row.tool.namespacedId);
    item.description = row.tool.classification;
    item.tooltip = `${row.tool.description}\nSchema: ${row.tool.schemaHash}\nServer hints are untrusted. Use Classify MCP Tool to change policy.`;
    item.iconPath = new vscode.ThemeIcon(row.tool.classification === "read_only" ? "eye" : "shield");
    return item;
  }
  dispose(): void { this.generation++; this.changed.dispose(); }
}
