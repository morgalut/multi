# ADR 0009 — Lossless recovery of oversized legacy events

- Status: **proposed**, pending human acceptance; recovery path not implemented.
- Context: review R-02; frozen v1 frame limit; Stage 01 continuation.

## Verified conflict

The old worker accepted some chat requests smaller than 64 KiB whose stored event wrapper exceeded 64 KiB. The new pre-commit frame guard prevents this for new writes, but it cannot make an existing oversized event fit a frozen v1 replay response. The current worker explicitly returns `INTERNAL / response exceeds frame size cap`; rows are preserved. The probe in `docs/reviews/legacy-frame-probe.mjs` creates the old valid row shape and reproduces the failure with a 65,398-byte request body.

Silently truncating payloads, skipping events, rewriting immutable evidence or raising the negotiated frame cap would weaken existing contracts. This affected compatibility path remains blocked pending a versioned recovery decision.

## Proposed decision

Add a negotiated v2 read method for bounded fragments of an immutable event, carrying the original event identity, content digest, total length and fragment position. Clients reassemble and validate the exact original bytes before applying the event. Maintain the existing event store and sequence; do not append replacement or synthetic history events. Validate lengths, offsets, resource limits and snapshot consistency on both sides.

Keep v1 fail-closed on unrepresentable legacy content and expose the preserved event's identity in a bounded diagnostic. Do not automatically delete a database or start a fresh session as a supposed recovery. Any alternative offline export/recovery must preserve the original database and validate the resulting artifact.

## Required verification and gate

Test a database written by the old worker, exact-byte payload reassembly, contiguous sequence after the recovered event, malformed/missing/duplicate fragments, concurrent writes, restart during transfer and refusal by v1 clients. Human approval of the negotiated contract is required before implementing or advertising lossless legacy recovery. New-write regression checks and development packaging can proceed independently.
