# Troubleshooting

Use this reference when the orchestrator, the run state, or a target repository behaves unexpectedly.

## Symptom: `Not a git repository`

Cause:

- `repoPath` in the task file does not point to a git worktree

Actions:

1. Verify the target repo path.
2. Run `git -C <repo> rev-parse --is-inside-work-tree`.
3. Fix the task file and rerun.

## Symptom: CLI shows usage error

Cause:

- no task file or resume target was passed

Actions:

Use one of:

```powershell
npm run dev -- .\path\to\task.json
npm run dev -- .\runs\<run-id>
npm run dev -- .\runs\<run-id>\run-state.json
```

## Symptom: online run cannot start Codex threads

Cause:

- missing or invalid `CODEX_API_KEY`
- invalid model or base URL

Actions:

1. verify `CODEX_API_KEY`
2. verify optional `CODEX_MODEL` and `CODEX_BASE_URL`
3. retry a baseline run

## Symptom: worker local tests fail

Inspect:

- `subtasks/<id>/test-report.json`
- `subtasks/<id>/failure-report.json`
- `subtasks/<id>/worker-report.json`
- `subtasks/<id>/patch.diff`

Interpretation:

- first failure should route into repair
- repeated failure after the configured repair limit should leave the subtask rejected or failed

## Symptom: worker stays blocked

Inspect:

- `subtasks/<id>/blocked-report.json`
- `subtasks/<id>/escalation-plan.json`
- `subtasks/<id>/review-verdict.json`
- `run-state.json`

Actions:

1. confirm the blocked path actually triggered
2. inspect whether manager escalation added useful context or commands
3. if the worker is still blocked after escalation, shrink the task scope or split the module boundary more narrowly

## Symptom: resume does not behave as expected

Inspect:

- `run-state.json`
- referenced artifact paths inside `run-state.json`
- retained worktree paths under `runs/<run-id>/worktrees/`

Actions:

1. verify the state file still points to real artifact paths
2. verify worktrees still exist when resume expects them
3. prefer resume only when the historical artifacts are intact
4. if state is corrupted, create a new run rather than mutating evidence invisibly

## Symptom: integration patch conflict

Inspect:

- `integration/conflict-report.json`
- `integration/conflict-resolution-report.json`
- `runs/<run-id>/worktrees/_integration`

Interpretation:

- a conflict report means `git apply --3way` failed for an approved patch
- a conflict resolution report means the resolver thread took over and made a manual merge edit

If the resolver failed:

1. inspect the integration worktree directly
2. inspect the failed subtask’s patch and work order
3. retry only if the user wants another attempt or if you are adjusting the resolver logic

## Symptom: `final-verdict.json` says accepted but confidence is low

Cause:

- the manager summary is only one layer of evidence

Actions:

Use the acceptance checklist:

- confirm deterministic global tests passed
- inspect approved subtasks
- verify scope and artifacts
- verify special paths that should have triggered actually triggered
