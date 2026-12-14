// Runs the BUILT dist/worker.js exactly as the extension does: through launchWorker() with VS Code's
// Electron binary (ELECTRON_RUN_AS_NODE=1, execArgv [], minimal env, protocol on fd 3).
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { launchWorker, type WorkerConnection } from "../../src/worker-launcher.js";
import { SessionController } from "../../src/session-controller.js";
import { tempDir, type TempDir } from "../unit/helpers.js";

const WORKER = fileURLToPath(new URL("../../dist/worker.js", import.meta.url));
const ELECTRON = process.env["VSCODE_EXECUTABLE"] ?? "/usr/share/code/code";
const peer = { name: "integration-test", build: "0" };

let tmp: TempDir;
const conns: WorkerConnection[] = [];
let stderr: string[] = [];

beforeAll(() => {
  if (!existsSync(WORKER)) throw new Error(`missing ${WORKER}; run the build first`);
  if (!existsSync(ELECTRON)) throw new Error(`VS Code Electron binary not found at ${ELECTRON} (set VSCODE_EXECUTABLE)`);
});
afterEach(async () => {
  for (const c of conns.splice(0)) await c.stop(1000);
  tmp?.cleanup();
  stderr = [];
});

async function launch(dbPath: string,allowTestModels=true): Promise<WorkerConnection> {
  const c = await launchWorker({ allowTestModels, execPath: ELECTRON, workerPath: WORKER, dbPath, peer, onStderrLine: (l) => stderr.push(l) });
  conns.push(c);
  return c;
}

describe("bundled worker under VS Code's Electron (ELECTRON_RUN_AS_NODE=1)", () => {
  it('production bootstrap lists no fake model and refuses unconfigured chat',async()=>{
    tmp=tempDir();const c=await launch(tmp.db,false);const controller=new SessionController(c.rpc,'prod');await controller.start();
    expect(await c.rpc.request('models.list',{})).toEqual([]);await expect(controller.send('must use real model')).rejects.toMatchObject({code:'CAPABILITY_UNSUPPORTED'});controller.dispose();
  });
  it("handshakes (v3 with the Stage 03 runtime), creates a session, streams the fake model to finished and restores after restart", async () => {
    tmp = tempDir();
    const a = await launch(tmp.db);
    expect(a.ack).toMatchObject({ type: "hello_ack", version: 14, peer: { name: "agent-studio-runtime" } });
    const c = new SessionController(a.rpc, "ws");
    await c.start();
    await c.send("bundle check");
    const deadline = Date.now() + 10_000;
    while (!c.events.some((e) => e.payload.kind === "model.stream_finished")) {
      if (Date.now() > deadline) throw new Error(`no finish; stderr: ${stderr.join("\n")}`);
      await new Promise((r) => setTimeout(r, 20));
    }
    const ids = c.events.map((e) => e.id);
    const exit = await a.stop();
    conns.splice(0);
    expect(exit).toEqual({ code: 0, signal: null });
    expect(stderr.some((l) => l.includes("database ready"))).toBe(true);

    const b = await launch(tmp.db);
    const c2 = new SessionController(b.rpc, "ws");
    await c2.start();
    expect(c2.events.map((e) => e.id)).toEqual(ids);
  });

  it("fails closed with a clear message when the database is unavailable (exit 69)", async () => {
    tmp = tempDir();
    const notADir = join(tmp.dir, "file");
    writeFileSync(notADir, "x");
    await expect(launch(join(notADir, "sessions.db"))).rejects.toMatchObject({ exit: { code: 69 }, message: expect.stringMatching(/PERSISTENCE_UNAVAILABLE/) });
  });

  it("R-01: a second worker for the same workspace DB is refused (exit 75) while the first lives; a restart after the first stops succeeds", async () => {
    tmp = tempDir();
    const a = await launch(tmp.db);
    const c = new SessionController(a.rpc, "ws");
    await c.start();
    await expect(launch(tmp.db)).rejects.toMatchObject({ exit: { code: 75 }, message: expect.stringMatching(/already open in another VS Code window/) });
    // The owner is unaffected and still serves requests.
    expect((await a.rpc.request("session.get", { sessionId: c.session!.id })).id).toBe(c.session!.id);
    await a.stop();
    conns.splice(0);
    const b = await launch(tmp.db);
    const c2 = new SessionController(b.rpc, "ws");
    await c2.start();
    expect(c2.session?.id).toBe(c.session!.id);
  });

  it("live saved conversations restore mode, policy and events while rejecting a foreign workspace", async () => {
    tmp = tempDir();
    const worker = await launch(tmp.db, false);
    const controller = new SessionController(worker.rpc, "history-workspace");
    await controller.start();
    const original = controller.session!.id;
    await controller.setMode("REVIEWER");
    await controller.togglePolicy();
    const originalEvents = controller.events.map(event => event.id);
    await controller.newSession();
    const fresh = controller.session!.id;
    expect(fresh).not.toBe(original);
    expect((await controller.savedSessions()).map(session => session.id)).toContain(original);
    await controller.openSavedSession(original);
    expect(controller.session).toMatchObject({ id: original, mode: "REVIEWER", policy: "AUTO" });
    expect(controller.events.map(event => event.id)).toEqual(originalEvents);
    const foreign = await worker.rpc.request("session.create", {workspaceId:"foreign-workspace",mode:"PLAN",policy:"MANUAL"});
    await expect(controller.openSavedSession(foreign.id)).rejects.toMatchObject({code:"POLICY_DENIED"});
    expect(controller.session!.id).toBe(original);
    expect(controller.events.map(event => event.id)).toEqual(originalEvents);
    await controller.openSavedSession(fresh);
    expect(controller.session!.id).toBe(fresh);
    expect(controller.events.some(event => event.payload.kind === "model.stream_started")).toBe(false);
    controller.dispose();
  });

  it("rejects a relative database path before spawning", async () => {
    tmp = tempDir();
    mkdirSync(join(tmp.dir, "x"));
    await expect(launch("relative.db")).rejects.toThrow(/absolute/);
  });
});
