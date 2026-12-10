import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const src = fileURLToPath(new URL("../src/", import.meta.url));
const importsOf = (file: string) => [...readFileSync(file, "utf8").matchAll(/from\s+"([^"]+)"/g)].map((m) => m[1] ?? "");
const files = (dir: string) => readdirSync(join(src, dir)).filter((f) => f.endsWith(".ts")).map((f) => join(src, dir, f));

describe("hexagonal boundaries", () => {
  it("domain imports only contracts and other domain modules (no node:, sqlite, vscode)", () => {
    for (const f of files("domain")) {
      for (const spec of importsOf(f)) {
        expect(spec === "@agent-studio/contracts" || spec.startsWith("./"), `${f}: ${spec}`).toBe(true);
      }
    }
  });

  it("ports and application do not import node:sqlite or vscode", () => {
    for (const f of [...files("ports"), ...files("application")]) {
      for (const spec of importsOf(f)) {
        expect(spec, f).not.toMatch(/sqlite|vscode|child_process/);
      }
    }
  });

  it("no source file imports child_process or uses dynamic require/import", () => {
    for (const dir of ["domain", "ports", "adapters", "application", "persistence", "worker"]) {
      for (const f of files(dir)) {
        if (f.endsWith("/adapters/native-safety.ts")) continue; // sole verified-native broker launch port
        const text = readFileSync(f, "utf8");
        expect(text, f).not.toMatch(/child_process|\brequire\(|\bimport\(/);
      }
    }
    const nativeAdapter = readFileSync(join(src, "adapters/native-safety.ts"), "utf8");
    expect(nativeAdapter).toContain('"--safety"');
    expect(nativeAdapter).toContain("shell: false");
  });
});
