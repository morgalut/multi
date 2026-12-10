# ADR 0007 — Project license

- Status: **accepted** — Apache-2.0 chosen by the user on 2026-12-08.
- Date: 2026-12-08
- Stage: 00 (discovery), part C
- Evidence: [docs/feasibility/dependencies.md §3, §5.1](../feasibility/dependencies.md)

## Context

DESIGN §12: "Proposed project license: Apache-2.0 or MIT; choose and record at stage 00 after reviewing dependency and distribution obligations. Do not copy upstream code without license review." The product is distributed as a VSIX (bundled JS + a native Rust binary per platform), so bundled third-party code is redistributed.

Licenses of candidate dependencies (registry `license` fields / `cargo info`, 2026-12-08):

| License | Packages |
|---|---|
| MIT | zod, esbuild, vitest, vite, @vscode/test-electron, @vscode/test-cli, @vscode/vsce, @types/vscode, @types/node, better-sqlite3, sql.js, @modelcontextprotocol/sdk (v1), rusqlite, libsqlite3-sys, tokio, nix; transitive: cross-spawn, eventsource, eventsource-parser, jose, path-key, pkce-challenge, shebang-* |
| ISC | isexe, which (transitive of cross-spawn) |
| Apache-2.0 | typescript (dev only), openai, @anthropic-ai/sdk, @google/genai, @modelcontextprotocol/client / core (v2) |
| MIT OR Apache-2.0 | serde, serde_json |
| Apache-2.0 WITH LLVM-exception OR Apache-2.0 OR MIT | rustix |
| Public domain | SQLite itself (bundled in Node / rusqlite `bundled`) — not re-verified today |

MCP v2 LICENSE file (installed 2.4.0): "The MCP project is undergoing a licensing transition from the MIT License to the Apache License, Version 2.0 … Contributions made by authors who originally licensed their work under the MIT License and who have not yet granted explicit permission to relicense remain licensed under the MIT License." No NOTICE files were present in the probe's installed packages.

No copyleft (GPL/LGPL/MPL) dependency was found in the candidate set. Transitive trees of provider SDKs and test tooling were **not** fully audited.

## Decision (proposed recommendation)

**Recommend Apache-2.0** for the project (TypeScript and Rust), with a `NOTICE` file and a generated third-party license bundle (`THIRD_PARTY_LICENSES`) shipped in each VSIX.

Rationale:
- Express patent grant and patent-retaliation clause — relevant for a product that executes code, applies patches and integrates multiple vendors' SDKs.
- Matches the license of key runtime dependencies (MCP v2 SDK, openai, @anthropic-ai/sdk, @google/genai); all MIT/ISC/BSD-style deps are compatible inbound to Apache-2.0.
- Rust ecosystem norm is `MIT OR Apache-2.0`; Apache-2.0 alone is compatible with all listed crates.

MIT remains a valid choice (shorter, maximally permissive, matches VS Code tooling), at the cost of no explicit patent grant. Dual `MIT OR Apache-2.0` is a third option common in Rust.

## Alternatives

- MIT: simplest; no patent grant; fewer notice obligations.
- `MIT OR Apache-2.0` dual: maximum downstream flexibility; slightly more admin.
- Copyleft (GPL/MPL): not proposed by DESIGN; would complicate marketplace distribution and contributor expectations.

## Consequences

- Apache-2.0 §4 obligations: include license text, state changes in modified files, preserve NOTICE content of Apache-licensed dependencies that ship one (none observed so far).
- Stage 01 adds an automated license check (lockfile-based allowlist: MIT, ISC, BSD-2/3-Clause, Apache-2.0, 0BSD, Unlicense/public domain; anything else fails CI until reviewed). Same for `cargo` (e.g. a `cargo deny`-style policy — tool choice not evaluated here).
- Contributors: decide whether a DCO or CLA is required (human decision, out of scope).
- Trademarks: do not use Anthropic/Claude/OpenAI/Codex names or logos as product branding (Anthropic legal page restricts name/logo use; https://code.claude.com/docs/en/legal-and-compliance).

## Evidence

- `npm view <pkg> license` and `cargo info <crate>` outputs, 2026-12-08.
- Installed transitive license list from `prototypes/sdk-probe/node_modules/*/package.json` (dependencies.md §5.1).
- `head node_modules/@modelcontextprotocol/client/LICENSE` (2.4.0).
