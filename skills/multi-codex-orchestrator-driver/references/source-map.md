# Source Map

Use this reference when modifying the orchestrator implementation, fixtures, or tests.

## Top-Level Layout

- `src/`
  - TypeScript control plane implementation
- `tests/`
  - repo-local regression tests for the control plane
- `runs/`
  - historical run outputs and retained worktrees
- `../examples/`
  - target repos and task fixtures used to drive the orchestrator
- `skills/multi-codex-orchestrator-driver/`
  - this project-local skill

## Source File Responsibilities

### `src/cli.ts`

Own:

- command-line entry
- task vs resume dispatch
- usage handling
- top-level run summary output

Touch this file when:

- adding new CLI flags
- changing resume target detection
- changing summary output shape

### `src/orchestrator.ts`

Own:

- end-to-end control flow
- manager planning
- worker execution
- repair loop
- blocked escalation
- review
- integration
- patch conflict resolution
- final verdict
- resume orchestration logic

Touch this file when:

- changing lifecycle behavior
- changing task execution order
- changing escalation or conflict semantics
- changing artifact loading on resume

### `src/codex-runtime.ts`

Own:

- Codex SDK client creation
- manager/worker thread options
- streamed JSON turn execution

Touch this file when:

- changing SDK usage
- changing sandbox mode or model reasoning defaults
- changing thread-start persistence behavior

### `src/state-store.ts`

Own:

- `run-state.json` persistence
- leases
- per-subtask durable state
- integration thread persistence

Touch this file when:

- adding new persistent lifecycle fields
- changing resume semantics
- adding new artifact paths or counters

### `src/artifacts.ts`

Own:

- writing all durable artifact files and markdown companions

Touch this file when:

- adding or renaming artifact types
- changing artifact shapes
- improving human-readable reports

### `src/git.ts`

Own:

- base commit resolution
- worktree creation
- patch collection
- patch apply and try-apply behavior

Touch this file when:

- changing integration patch mechanics
- changing worktree behavior
- improving conflict detection

### `src/types.ts`

Own:

- shared runtime contracts and persistent types

Touch this file when:

- adding task fields
- adding run-state fields
- adding new artifact report shapes

### `src/schemas.ts`

Own:

- JSON schemas used for manager, worker, review, escalation, and resolver outputs

Touch this file when:

- adding fields to agent-generated JSON
- changing validation requirements

## Fixtures And Tests

### `../examples/sample-task.json`

Use for baseline online system validation.

### `../examples/conflict-task.json`

Use for online conflict-path validation.

### `../examples/conflict-target-repo/`

Use as the deliberately conflicting integration fixture. Two approved patches are supposed to overlap on the same return line.

### `tests/conflict-resolver.test.ts`

Use as the offline, deterministic conflict-regression test. It does not call remote Codex. It validates:

- two approved overlapping patches
- conflict detection during integration
- conflict-report artifact generation
- resolver takeover
- post-resolution global test success

## Safe Extension Procedure

When extending the orchestrator:

1. change the source file that owns the behavior
2. update or add a fixture if user-visible behavior changed
3. update or add a deterministic regression test
4. update `README.md` if operators need new instructions
5. update this skill if the operating contract or acceptance logic changed

## Common Extension Patterns

### Add a new task-input field

Update:

- `src/types.ts`
- `src/orchestrator.ts` normalization and usage
- `references/task-input-template.json`
- any affected tests
- `README.md` and this skill if operators need to know about it

### Add a new artifact

Update:

- `src/types.ts`
- `src/artifacts.ts`
- `src/state-store.ts` if it must persist in `run-state.json`
- `references/artifacts-and-lifecycle.md`
- `references/acceptance-checklist.md` if it matters for signoff

### Change blocked escalation behavior

Update:

- `src/orchestrator.ts`
- `src/schemas.ts`
- `src/types.ts`
- blocked-path tests or fixtures
- `references/troubleshooting.md`

### Change patch conflict behavior

Update:

- `src/git.ts`
- `src/orchestrator.ts`
- `src/types.ts`
- `tests/conflict-resolver.test.ts`
- `../examples/conflict-task.json` or `../examples/conflict-target-repo/` if operator semantics changed
