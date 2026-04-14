# Runbook

Use this runbook when you need to launch, resume, or operate the Multi Codex Orchestrator end to end.

## 1. Preflight

Run these from `multi-codex-orchestrator/`:

```powershell
npm run typecheck
npm test
```

Interpret them correctly:

- `npm run typecheck` validates the TypeScript control plane.
- `npm test` exercises the offline conflict-resolver regression at `tests/conflict-resolver.test.ts`.
- Neither command launches live Codex threads.

For live online runs, ensure:

```powershell
$env:CODEX_API_KEY = "<key>"
$env:CODEX_MODEL = "<model>"   # optional
$env:CODEX_BASE_URL = "<url>"  # optional
```

## 2. Choose a Run Mode

### Baseline validation

```powershell
npm run dev -- ..\examples\sample-task.json
```

Use this when you want to validate:

- manager planning
- parallel workers
- repair loop behavior
- review and integration
- final verdict generation

### Conflict-path validation

```powershell
npm run dev -- ..\examples\conflict-task.json
```

Use this when you want to validate:

- ordered patch application
- integration patch conflicts
- conflict report generation
- conflict resolver takeover
- post-resolution global tests

### Custom user repository

1. Copy `references/task-input-template.json` into a real task file.
2. Fill `repoPath`, `goal`, `acceptanceCriteria`, `constraints`, and `globalTestCommands`.
3. Run:

```powershell
npm run dev -- .\path\to\task.json
```

### Resume

Use one of:

```powershell
npm run dev -- .\runs\<run-id>
npm run dev -- .\runs\<run-id>\run-state.json
npm run dev -- --resume=.\runs\<run-id>
```

Prefer resume whenever:

- `run-state.json` exists
- worktree artifacts are still present
- the user wants continuity rather than a clean restart

## 3. Understand What the CLI Does

`src/cli.ts` supports two entry paths:

- fresh run from a task JSON
- resume from a run directory or `run-state.json`

The CLI prints:

- `runId`
- `outputDir`
- `baseCommit`
- `finalStatus`
- final summary string

Treat that as a headline only. Inspect artifacts before making acceptance claims.

## 4. Inspect the Run Directory

After a run, inspect:

- `runs/<run-id>/task-input.json`
- `runs/<run-id>/task-spec.json`
- `runs/<run-id>/run-state.json`
- `runs/<run-id>/subtasks/<id>/work-order.json`
- `runs/<run-id>/subtasks/<id>/worker-report.json`
- `runs/<run-id>/subtasks/<id>/patch.diff`
- `runs/<run-id>/subtasks/<id>/test-report.json`
- `runs/<run-id>/subtasks/<id>/blocked-report.json` when blocked escalation happened
- `runs/<run-id>/subtasks/<id>/escalation-plan.json` when manager escalation happened
- `runs/<run-id>/subtasks/<id>/review-verdict.json`
- `runs/<run-id>/integration/conflict-report.json` when patch application failed
- `runs/<run-id>/integration/conflict-resolution-report.json` when resolver took over
- `runs/<run-id>/integration/global-test-report.json`
- `runs/<run-id>/final-verdict.json`

## 5. Decide What To Do Next

### If the run succeeded cleanly

- confirm global deterministic tests passed
- confirm approved subtasks match patch scope and acceptance criteria
- report the run directory and final status

### If the run failed before or during worker execution

- inspect `run-state.json`
- inspect per-subtask worker, failure, blocked, and review artifacts
- decide whether to `resume` or to re-plan the task file

### If the run failed during integration

- inspect `integration/conflict-report.json`
- inspect `integration/conflict-resolution-report.json`
- inspect the integration worktree retained under `runs/<run-id>/worktrees/_integration`

### If the user wants a clean rerun

Prefer creating a new run with an updated task file. Do not mutate old artifacts unless you are intentionally continuing that exact run.

## 6. Operating Recommendations

- Use `sample-task.json` first after meaningful code changes to the orchestrator.
- Use `conflict-task.json` when touching integration or patch application logic.
- Keep custom task goals crisp. Vague task files produce weak planning and ambiguous verification.
- Keep `globalTestCommands` deterministic and self-contained.
- Keep acceptance criteria concrete enough that a manager thread can plan clear subtasks.
