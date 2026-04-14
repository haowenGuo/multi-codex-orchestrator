# Acceptance Checklist

Use this checklist when the user asks for acceptance, signoff, confidence, or “is this ready?”

## Control-Plane Acceptance

Run these first if the orchestrator code changed:

```powershell
npm run typecheck
npm test
```

Require both to pass before claiming the control plane is healthy.

## Online Run Acceptance

For a real online run, require all of the following:

1. The CLI completed without crashing.
2. A new run directory exists under `runs/<run-id>/`.
3. `run-state.json` exists and is internally consistent.
4. `task-spec.json` exists.
5. Every executed subtask has:
   - `work-order.json`
   - `worker-report.json`
   - `patch.diff`
   - `test-report.json`
   - `review-verdict.json`
6. `integration/global-test-report.json` exists when global tests were expected.
7. `final-verdict.json` exists.
8. Deterministic global tests passed.

## Subtask Acceptance

For each approved subtask, verify:

- changed files stay inside declared `fileScope`
- the patch is non-empty unless an intentional no-op is justified
- local verification passed or was intentionally skipped with a clear reason
- the review verdict is `approved`

Reject or question acceptance if:

- the worker remained `blocked`
- local tests failed and were not repaired
- the review verdict is `rejected`
- the patch scope drifted outside the work order

## Resume Acceptance

When validating resume behavior, require evidence that the system reused state rather than silently starting over:

- `run-state.json` existed before resume
- relevant thread IDs were reused
- completed worker artifacts were reloaded when possible
- interrupted repair or blocked flows resumed from persisted artifacts
- the resumed run still produced a coherent final verdict and deterministic test evidence

## Conflict-Path Acceptance

When validating the conflict resolver, require all of the following:

- `integration/conflict-report.json` exists
- `integration/conflict-resolution-report.json` exists
- the integration worktree reflects the merged intent, not just one side of the conflict
- global tests passed after resolution

Use `..\examples\conflict-task.json` for online conflict-path validation and `npm test` for offline regression.

## Report Shape

When reporting acceptance, summarize in this order:

1. what was validated
2. what commands ran
3. whether deterministic tests passed
4. whether blocked escalation or conflict resolution triggered
5. where the run directory is
6. what residual risks remain

## Hard Stops

Do not accept the run if any of these are true:

- global deterministic tests failed
- final artifacts are missing
- approved subtasks changed files outside scope
- the run ended in `failed`
- the user asked for acceptance of a behavior that was never actually exercised
