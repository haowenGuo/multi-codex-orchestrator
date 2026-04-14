---
name: multi-codex-orchestrator-driver
description: Operate, validate, resume, troubleshoot, and extend the repository-local Multi Codex Orchestrator in `multi-codex-orchestrator/`. Use when Codex needs to launch multi-agent coding runs from task JSON, inspect artifact-driven state, perform acceptance, recover interrupted runs, exercise blocked-escalation or patch-conflict flows, or modify the orchestrator implementation, examples, and regression tests.
---

# Multi Codex Orchestrator Driver

## Overview

Drive the repo-local multi-agent control plane in `multi-codex-orchestrator/` as an operator and maintainer. Launch or resume runs, inspect artifact-driven state, accept or reject outcomes using deterministic evidence, and extend the orchestrator without bypassing its manager/worker/review/integration lifecycle.

Treat this system as a control plane around strong coding agents, not as a prompt wrapper. Its job is to create worktrees, route tasks through manager and worker Codex threads, persist state, recover from interruption, escalate blocked work, resolve integration conflicts, and produce auditable artifacts.

## Quick Start

1. Work from the repository root `multi-codex-orchestrator/`.
2. Validate the control plane first:
   - `npm run typecheck`
   - `npm test`
3. Choose a run mode:
   - Baseline online run: `npm run dev -- ..\examples\sample-task.json`
   - Conflict-path online run: `npm run dev -- ..\examples\conflict-task.json`
   - Resume interrupted run: `npm run dev -- .\runs\<run-id>`
   - Custom run: create a task file from [references/task-input-template.json](references/task-input-template.json)
4. Inspect `runs/<run-id>/run-state.json`, per-subtask artifacts, integration artifacts, and `final-verdict.json` before declaring success.
5. Prefer `resume` over re-running from scratch whenever `run-state.json` and worktrees still exist.

## Decide What To Do

Use this decision table:

- User wants a smoke test of the whole system:
  - Run `npm run typecheck`
  - Run `npm test`
  - Run `npm run dev -- ..\examples\sample-task.json`
  - Read [references/acceptance-checklist.md](references/acceptance-checklist.md)

- User wants to validate patch-conflict handling:
  - Run `npm test`
  - Run `npm run dev -- ..\examples\conflict-task.json`
  - Read [references/acceptance-checklist.md](references/acceptance-checklist.md) and [references/artifacts-and-lifecycle.md](references/artifacts-and-lifecycle.md)

- User wants to resume or investigate an interrupted run:
  - Read `runs/<run-id>/run-state.json`
  - Run `npm run dev -- .\runs\<run-id>`
  - Read [references/artifacts-and-lifecycle.md](references/artifacts-and-lifecycle.md) and [references/troubleshooting.md](references/troubleshooting.md)

- User wants to run the system on a new repository:
  - Copy [references/task-input-template.json](references/task-input-template.json)
  - Fill it with a real repo path, acceptance criteria, and deterministic global tests
  - Run `npm run dev -- <task-file>`
  - Read [references/runbook.md](references/runbook.md)

- User wants to modify the orchestrator itself:
  - Read [references/source-map.md](references/source-map.md)
  - Update code, examples, tests, and this skill together

## Core Invariants

Keep these invariants intact while driving or extending the system:

- Pass structured artifacts between agents. Do not rely on natural-language “done” messages as the source of truth.
- Use `git worktree` as the parallel unit. Do not let multiple workers share one mutable directory.
- Keep each subtask narrow enough to fit inside one worker’s high-quality context window.
- Require each subtask to have local verification. Final acceptance still depends on deterministic integration tests.
- Keep integration in the control plane. Workers do not own final merge order.
- Prefer repair loops over full reruns when local verification fails.
- Route `blocked` worker outcomes back through manager escalation instead of letting the worker spin.
- Resolve patch conflicts in the integration worktree instead of rerunning every worker by default.
- Treat `run-state.json` as the durable source of truth for resume, leases, thread IDs, and artifact paths.

## Environment

Before running real online tasks, ensure these are available:

- `CODEX_API_KEY`: required for online Codex SDK runs
- `CODEX_MODEL`: optional model override
- `CODEX_BASE_URL`: optional API base override

PowerShell example:

```powershell
$env:CODEX_API_KEY = "<key>"
$env:CODEX_MODEL = "<model>"
```

`managerReasoningEffort`, `workerReasoningEffort`, `maxWorkers`, `maxRepairAttempts`, `maxBlockedEscalations`, and `maxConflictResolutionAttempts` live in the task JSON, not in the CLI.

## Operating Rules

Follow these rules when you operate the system:

1. Validate the orchestrator repo before trusting new runs:
   - `npm run typecheck`
   - `npm test`

2. Prefer the built-in fixtures before a custom repo:
   - `..\examples\sample-task.json` for baseline
   - `..\examples\conflict-task.json` for conflict-path validation

3. Build custom task files explicitly:
   - Start from [references/task-input-template.json](references/task-input-template.json)
   - Keep acceptance criteria crisp and testable
   - Keep global tests deterministic

4. Inspect the run directory after every meaningful run:
   - `task-input.json`
   - `task-spec.json`
   - `subtasks/<id>/...`
   - `integration/...`
   - `final-verdict.json`
   - `run-state.json`

5. Use deterministic evidence for acceptance:
   - `finalVerdict.status`
   - local worker test reports
   - integration/global test report
   - actual patch scopes and artifact consistency

6. Prefer resume over restart:
   - Resume when there is a valid `run-state.json`
   - Restart only when the run state is corrupted, the worktrees are gone, or the user explicitly wants a clean rerun

7. Keep inspection work non-destructive:
   - Do not delete worktrees unless the user asks
   - Do not rewrite old run artifacts unless you are intentionally continuing that run

## Read These References On Demand

Read only what the current task needs:

- [references/runbook.md](references/runbook.md)
  - Read when launching, resuming, or operating the system end to end.

- [references/task-input-template.json](references/task-input-template.json)
  - Read when creating a new custom run configuration.

- [references/artifacts-and-lifecycle.md](references/artifacts-and-lifecycle.md)
  - Read when inspecting run outputs, understanding state transitions, or debugging resume behavior.

- [references/acceptance-checklist.md](references/acceptance-checklist.md)
  - Read when the user asks for acceptance, verification, signoff, or confidence assessment.

- [references/troubleshooting.md](references/troubleshooting.md)
  - Read when runs fail, block, conflict, or behave unexpectedly.

- [references/source-map.md](references/source-map.md)
  - Read when modifying the orchestrator implementation, adding features, or updating tests and examples.

## Default Operator Loop

Use this loop unless the user clearly asks for something narrower:

1. Classify the request:
   - baseline validation
   - conflict validation
   - custom run
   - resume
   - acceptance
   - extension

2. Validate the control plane if code has changed or trust is low:
   - `npm run typecheck`
   - `npm test`

3. Run or resume the orchestrator.

4. Inspect artifacts before summarizing.

5. Report outcome in terms of:
   - what command ran
   - where the run directory is
   - what the deterministic tests said
   - whether subtasks were approved/rejected/blocked
   - whether resume, blocked escalation, or conflict resolution triggered

6. If the user asked for changes to the orchestrator:
   - update code
   - update examples or fixtures if behavior changed
   - update regression tests
   - update this skill if the operating contract changed

## Do Not Do These Things

- Do not treat `npm test` in the orchestrator repo as a full online end-to-end run. It is currently an offline conflict-resolver regression.
- Do not accept a run only because `final-verdict.json` says `accepted`.
- Do not skip artifact inspection when a run exercised blocked escalation or conflict resolution.
- Do not rewrite a user repo task file in place unless the user asked for that exact edit.
- Do not collapse multiple worker scopes into one shared mutable workspace.
- Do not remove historical run directories as cleanup unless asked.

## Output Shape

When reporting to the user or another controller Codex, summarize in this order:

1. What mode you ran: baseline, conflict, custom, resume, acceptance, or extension
2. What deterministic commands ran and whether they passed
3. Where the run directory or changed files live
4. What the run artifacts prove
5. What remains risky or unresolved

If the task was an acceptance pass, use [references/acceptance-checklist.md](references/acceptance-checklist.md) as the reporting frame.
