import { expect, it } from "vitest";
import type { Session } from "@agent-studio/contracts";
import { HarnessService } from "../src/models/harnesses/service.js";
import { RuntimeService } from "../src/application/runtime-service.js";
import { SqliteUnitOfWork } from "../src/persistence/sqlite.js";
import { seqIds, fixedClock, tempDir } from "./helpers.js";
it("exposes disabled build profiles, durably logs assessment and rejects launch/config authority", async () => {
  const tmp = tempDir(), ids = seqIds(130), clock = fixedClock(), uow = SqliteUnitOfWork.open(tmp.db, { ids, clock }), runtime = new RuntimeService({allowTestModels:true, uow, ids, clock }), service = new HarnessService(runtime);
  try {
    const session = await runtime.handle("session.create", { workspaceId: "harness-fixture", mode: "REVIEWER", policy: "AUTO" }) as Session;
    const list = await service.handle("harness.list", { sessionId: session.id }) as { items: { productionEnabled: boolean }[] }; expect(list.items).toHaveLength(3); expect(list.items.every(i => !i.productionEnabled)).toBe(true);
    const input = { sessionId: session.id, kind: "codex_app_server" };
    const inspected = await service.handle("harness.inspect", input) as { reasons: string[]; detail: string };
    expect(inspected).toMatchObject({ productionEnabled: false, auth: "documented_chatgpt_browser" });
    expect(inspected.reasons).not.toContain("HOST_LAUNCH_NOT_IMPLEMENTED"); expect(inspected.detail).toContain("experimental native bridge");
    expect(uow.read(tx => [...tx.events.backward(session.id)])[0]!.payload).toMatchObject({ kind: "harness.compatibility_checked", productionEnabled: false });
    for (const method of ["harness.launch", "harness.signIn", "harness.exec", "harness.configure"]) await expect(service.handle(method, input)).rejects.toMatchObject({ code: "INVALID_MESSAGE" });
    await expect(service.handle("harness.inspect", { ...input, productionEnabled: true, unsafeAllow: true })).rejects.toMatchObject({ code: "INVALID_MESSAGE" });
    expect(runtime.getSession(session.id)).toEqual(session); expect(uow.read(tx => tx.workflow.tasks(session.id))).toEqual([]);
  } finally { await runtime.dispose(); uow.close(); tmp.cleanup(); }
});
