import Mocha from "mocha";
import { registerPhase1 } from "./phase1.js";
import { registerPhase2 } from "./phase2.js";

export function run(): Promise<void> {
  const mocha = new Mocha({ ui: "tdd", color: false, timeout: 30_000, reporter: "spec" });
  // Expose the TDD globals (suite/test/suiteSetup) and register the bundled suites.
  mocha.suite.emit("pre-require", globalThis, "agent-studio-e2e", mocha);
  const phase = process.env["AS_E2E_PHASE"] ?? "1";
  if (phase === "2") registerPhase2();
  else registerPhase1();
  return new Promise((resolve, reject) => {
    mocha.run((failures) => (failures > 0 ? reject(new Error(`${failures} test(s) failed`)) : resolve()));
  });
}
