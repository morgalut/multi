# ADR 0008 — Durable mutation identity

- Status: **proposed**, pending human acceptance; not implemented in protocol v1.
- Context: DESIGN §3.1–3.2; ADR 0003; review R-03; Stage 01 continuation.

## Problem

Protocol v1 uses numeric request IDs scoped to one connection. A new connection starts again at 1. These IDs cannot distinguish a legitimate new action from a retry of an action committed before a disconnect. The strict frozen envelope has no durable mutation key. Reusing a connection-local ID is rejected before dispatch, but that is not cross-connection idempotency.

Silently adding fields to v1 would break its frozen strict schemas. Automatically sending an uncertain mutation again could duplicate it. This conflicts with the design requirement for durable replay safety and requires an explicit versioned decision.

## Proposed decision

Negotiate protocol v2 before introducing durable mutation retries. Require a caller-generated UUID mutation key on state-changing requests. The runtime's existing single SQLite owner records the key, canonical method/params fingerprint, committed outcome and workflow events in the same transaction. Define canonical encoding and limits as part of that version; do not introduce another event writer or policy engine.

An identical key and fingerprint returns its committed result without executing again. Reusing a key with a different fingerprint returns `CONFLICT`. An absent or unknown outcome requires reconciliation; it never authorizes a fresh execution. Bound retained identities and document retention before enabling retries; expiring a key must not make an old retry execute as a new action.

## Current v1 behavior

The client never automatically retries a mutation after timeout, connection loss or an invalid success result. It reports `UNKNOWN_OUTCOME` with guidance to inspect session history before another submission. The worker rejects reused IDs on a connection and fails closed if its bounded replay tracking capacity is exhausted. Unique out-of-order v1 IDs remain valid. Reconnection restores state using reads, not by retransmitting pending mutations.

## Required verification before enabling v2

Test duplicate requests before and after completion; changed payload with the same key; disconnect immediately before and after commit; crash and restart; concurrent submissions with one key; oversized outcomes; retention boundaries; and event/result atomicity. No provider, MCP or privileged action may treat a v1 numeric ID as durable authorization.

## Consequences and gate

This proposal preserves the existing v1 wire schemas and documents the remaining limitation. It does not claim that Stage 01 already provides durable cross-connection exactly-once mutations. Human review must decide the v2 scope before dependent mutation-retry functionality proceeds. Stage 02 is not authorized by this ADR.
