import {registerPhase15} from './phase15.js';
import {registerPhase14} from './phase14.js';
import { registerPhase13 } from "./phase13.js";
import { registerPhase12 } from "./phase12.js";
import { registerPhase11 } from "./phase11.js";
import Mocha from "mocha";
import { registerPhase1 } from "./phase1.js";
import { registerPhase2 } from "./phase2.js";
import { registerPhase3 } from "./phase3.js";
import { registerPhase5 } from "./phase5.js";
import { registerPhase4 } from "./phase4.js";
import { registerPhase6 } from "./phase6.js";
import { registerPhase7 } from "./phase7.js";
import { registerPhase8 } from "./phase8.js";
import { registerPhase10 } from "./phase10.js";
import { registerPhase9 } from "./phase9.js";

export function run(): Promise<void> {
  const mocha = new Mocha({ ui: "tdd", color: false, timeout: 30_000, reporter: "spec" });
  // Expose the TDD globals (suite/test/suiteSetup) and register the bundled suites.
  mocha.suite.emit("pre-require", globalThis, "agent-studio-e2e", mocha);
  const phase = process.env["AS_E2E_PHASE"] ?? "1";
  if(phase === "15") registerPhase15();
  else if(phase === "14") registerPhase14();
  else if (phase === "2") registerPhase2();
  else if (phase === "13") registerPhase13();
  else if (phase === "12") registerPhase12();
  else if (phase === "11") registerPhase11();
  else if (phase === "10") registerPhase10();
  else if (phase === "9") registerPhase9();
  else if (phase === "8") registerPhase8();
  else if (phase === "7") registerPhase7();
  else if (phase === "6") registerPhase6();
  else if (phase === "3") registerPhase3();
  else if (phase === "5") registerPhase5();
  else if (phase === "4") registerPhase4();
  else registerPhase1();
  return new Promise((resolve, reject) => {
    mocha.run((failures) => (failures > 0 ? reject(new Error(`${failures} test(s) failed`)) : resolve()));
  });
}
