import { describe, expect, it, vi } from "vitest";
import { NativeSafetyConnection } from "../src/adapters/native-safety.js";
import { DomainError } from "../src/domain/errors.js";

describe("native patch transport loss", () => {
  it.each(["patch.execute", "patch.capture", "patch.scratch.edit", "patch.rollback.prepare", "patch.decide", "patch.test.start", "patch.test.attach"])("preserves unknown outcome for an invalid response after %s dispatch", async method => {
    const connection = new NativeSafetyConnection();
    const write = vi.fn();
    Object.assign(connection, { pipe: { write, end: vi.fn() } });
    const pending = connection.request(method, {});
    const assertion = expect(pending).rejects.toMatchObject({ code: "UNKNOWN_OUTCOME" });
    connection.close(new DomainError("PROTOCOL_ERROR", "invalid native response"));
    await assertion;
    expect(write).toHaveBeenCalledOnce();
    await expect(connection.request(method, {})).rejects.toMatchObject({ code: "UNKNOWN_OUTCOME" });
    expect(write).toHaveBeenCalledOnce();
  });
});
