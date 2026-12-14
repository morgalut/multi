# ADR 0024 — Bounded cached model discovery

Status: proposed. Scope: direct API/local model chat repair; no account activation.

Evidence: a 500-model fixture exceeds the 64KiB RPC frame limit in the legacy unbounded list. Gemini lists `generateContent` as a supported generation method; stream generation uses a separate transport endpoint. An empty new-session binding disables chat despite saved credentials.

Decision: additive protocol v12 provides revision-pinned pages (16 models or 4 connections). Existing frozen schemas/frame limits remain unchanged. Legacy list/probe results return byte-bounded prefixes; the complete probe cache stays in the existing database. Extension traversal has page/count/time budgets, rejects duplicate/stale results and never retries a mutation. Connection order is preserved on the legacy method. Missing credentials, denied egress and unsupported native isolation still fail closed.

New sessions revalidate the explicitly selected real model/fallback through the existing runtime binding contract. History and approvals start fresh; Fake is never inherited. Older cached Gemini capabilities can be explicitly refreshed before selection. Logs retain redacted error titles and underlying technical compatibility evidence. Account sign-in stays disabled; direct API chat does not depend on it.

Tradeoffs: old clients see a bounded prefix; global extension catalogs over 2000 entries fail visibly. Paging hashes the finite cached inventory to reject concurrent edits; it starts no network probe. An individual RPC retains its own deadline, so the 15-second traversal budget is checked between replies. No schema migration, registry, writer or permission engine is added.

References: [Google models](https://ai.google.dev/api/models), [streaming generation](https://ai.google.dev/api/generate-content).
