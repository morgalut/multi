'use strict';
// DISPOSABLE Stage 00 prototype test launcher.
// Uses the locally installed VS Code binary by default (no download) to keep the run
// offline-capable. Override with VSCODE_EXECUTABLE=/path/to/code or VSCODE_EXECUTABLE=download.
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { runTests } = require('@vscode/test-electron');

async function main() {
  const extensionDevelopmentPath = path.resolve(__dirname, '..');
  const extensionTestsPath = path.resolve(__dirname, 'suite', 'index.js');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agentstudio-proto-vscode-'));
  const opts = {
    extensionDevelopmentPath,
    extensionTestsPath,
    launchArgs: [
      '--user-data-dir', path.join(tmp, 'user-data'),
      '--extensions-dir', path.join(tmp, 'extensions'),
      '--disable-extensions',
      '--disable-gpu',
      '--skip-welcome',
      '--skip-release-notes',
      '--new-window',
    ],
  };
  const exe = process.env.VSCODE_EXECUTABLE || '/usr/share/code/code';
  if (exe !== 'download') opts.vscodeExecutablePath = exe;
  console.log('[runTest] vscodeExecutablePath =', opts.vscodeExecutablePath || '(download stable)');
  console.log('[runTest] tmp profile =', tmp);
  try {
    const code = await runTests(opts);
    console.log('[runTest] runTests resolved with', code);
  } catch (err) {
    console.error('[runTest] FAILED:', err && err.message ? err.message : err);
    process.exit(1);
  }
}
main();
