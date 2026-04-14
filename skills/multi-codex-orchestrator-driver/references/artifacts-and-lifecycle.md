# Artifacts And Lifecycle

Use this reference when you need to understand what the control plane persisted, what a run status means, and how resume should behave.

## Run Lifecycle

Top-level run statuses live in `run-state.json`:

- `created`
- `planning`
- `executing`
- `reviewing`
- `integrating`
- `completed`
- `failed`

Interpret them this way:

- `planning`: manager thread is creating or reloading `task-spec.json`
- `executing`: worker or repair activity is active, or subtasks are being revisited
- `reviewing`: manager is reviewing worker output
- `integrating`: approved patches are being applied and globally tested
- `completed`: final verdict exists and the run has reached a terminal state
- `failed`: the control plane itself hit an unrecoverable error

## Subtask Lifecycle

Each subtask keeps its own state:

- `queued`
- `running`
- `blocked`
- `repairing`
- `reviewing`
- `approved`
- `rejected`
- `failed`

Interpret them this way:

- `blocked`: worker returned `blocked`; manager escalation may be required or already persisted
- `repairing`: local verification failed and a repair thread is active or resumable
- `approved` / `rejected`: review completed; integration only consumes approved subtasks

## Artifact Contract

The system is artifact-first. Treat these artifacts as the durable handoff surfaces:

- `task-input.json`: user-level intent and operator knobs
- `task-spec.json`: manager planning output
- `work-order.json` / `work-order.md`: subtask contract pushed to the worker
- `worker-report.json`: worker self-report
- `patch.diff`: worker-delivered patch bundle
- `test-report.json`: deterministic local verification result
- `failure-report.json`: minimal repair context after local test failure
- `blocked-report.json`: blocked worker context escalated to the manager
- `escalation-plan.json`: manager guidance for re-entering a blocked subtask
- `review-verdict.json`: manager approval or rejection for a subtask
- `conflict-report.json`: integration patch application failure context
- `conflict-resolution-report.json`: resolver output after conflict repair
- `global-test-report.json`: deterministic final integration verification
- `final-verdict.json`: manager closeout verdict

## Lease Model

Worktree leases are persisted in `run-state.json`:

- worker subtasks have one lease each
- integration has its own lease
- released leases are retained for inspection by default

Do not assume a released lease means the subtask can be discarded. Resume logic may still need its worktree and artifacts.

## Resume Semantics

The orchestrator can recover from multiple points:

- completed run:
  - rebuild summary from artifacts
  - do not call Codex again

- planned run with existing `task-spec.json`:
  - reuse manager thread and task spec

- subtask already executed with persisted worker/test artifacts:
  - reload artifacts
  - do not rerun the worker

- subtask in `repairing`:
  - resume the last repair thread

- subtask in `blocked` with an existing `escalation-plan.json`:
  - reload the blocked worker result
  - reuse the persisted escalation plan
  - continue on the same worker thread

## Signals To Inspect

When a run behaves unexpectedly, inspect these first:

- `run-state.json`
  - `status`
  - `managerThreadId`
  - `integrationThreadId`
  - per-subtask `workerThreadId`
  - per-subtask `repairThreadIds`
  - `integrationConflictReportPath`
  - `integrationConflictResolutionPath`

- per-subtask artifacts
  - worker report
  - patch
  - local tests
  - failure/blocked/escalation artifacts
  - review verdict

- integration artifacts
  - `integration-order.md`
  - conflict artifacts when present
  - global test report

## What Counts As Evidence

Use this evidence hierarchy:

1. deterministic test reports
2. patch content and changed files
3. review verdicts
4. final verdict
5. CLI summary output

Never invert this order during acceptance.
