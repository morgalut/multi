# Evaluation security entrypoint

Stage11's offline context, feedback, harness-event and proposal-authority adversarial checks run in `packages/runtime/test/evaluation-adversarial.test.ts` through the existing Vitest configuration. They exercise current deterministic boundaries without launching a harness or sandbox and do not certify production isolation. See `docs/EVALUATION.md`.
