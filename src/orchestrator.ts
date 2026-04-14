import path from "node:path";
import {
  writeBlockedReport,
  writeConflictReport,
  writeConflictResolutionReport,
  writeEscalationPlan,
  writeFailureReport,
  writeReviewVerdict,
  writeTaskInput,
  writeTaskSpec,
  writeTestReport,
  writeWorkOrder,
  writeWorkerArtifacts
} from "./artifacts.js";
import {
  createManagerThread,
  createWorkerThread,
  resumeManagerThread,
  resumeWorkerThread,
  runJson,
  type RuntimeOptions
} from "./codex-runtime.js";
import { createRunId, ensureDir, markdownList, pathExists, readJson, writeJson, writeText } from "./fs-utils.js";
import {
  collectPatch,
  createDetachedWorktree,
  ensureGitRepo,
  listChangedFiles,
  removeWorktree,
  resolveBaseCommit,
  tryApplyPatch
} from "./git.js";
import {
  blockedEscalationSchema,
  conflictResolutionSchema,
  finalVerdictSchema,
  reviewVerdictSchema,
  taskSpecSchema,
  workerReportSchema
} from "./schemas.js";
import { runShellCommand } from "./process-utils.js";
import { RunStateStore } from "./state-store.js";
import type {
  BlockedEscalationPlan,
  BlockedReport,
  ConflictResolutionReport,
  FailureReport,
  FinalVerdict,
  PatchConflictReport,
  ReviewVerdict,
  ReviewedSubTaskResult,
  RunState,
  RunSummary,
  SubTaskExecutionResult,
  SubTaskRunState,
  SubTaskSpec,
  TaskInput,
  TaskSpec,
  TestReport,
  WorkerReport
} from "./types.js";

function normalizeTaskInput(input: TaskInput): TaskInput {
  return {
    ...input,
    acceptanceCriteria: input.acceptanceCriteria ?? [],
    constraints: input.constraints ?? [],
    globalTestCommands: input.globalTestCommands ?? [],
    maxWorkers: input.maxWorkers ?? 3,
    maxRepairAttempts: input.maxRepairAttempts ?? 1,
    maxBlockedEscalations: input.maxBlockedEscalations ?? 1,
    maxConflictResolutionAttempts: input.maxConflictResolutionAttempts ?? 1
  };
}

function buildRuntimeOptions(input: TaskInput): RuntimeOptions {
  return {
    model: input.model ?? process.env.CODEX_MODEL,
    apiKey: process.env.CODEX_API_KEY,
    baseUrl: process.env.CODEX_BASE_URL,
    managerReasoningEffort: input.managerReasoningEffort,
    workerReasoningEffort: input.workerReasoningEffort
  };
}

function inScope(filePath: string, scopes: string[]) {
  return scopes.some((scope) => filePath === scope || filePath.startsWith(`${scope}/`) || filePath.startsWith(`${scope}\\`));
}

function uniqueStrings(values: string[]) {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))];
}

function sortIdsByOrder(ids: string[], preferredOrder: string[]) {
  const orderIndex = new Map(preferredOrder.map((id, index) => [id, index]));
  return [...ids].sort((left, right) => {
    const leftIndex = orderIndex.get(left) ?? Number.MAX_SAFE_INTEGER;
    const rightIndex = orderIndex.get(right) ?? Number.MAX_SAFE_INTEGER;
    return leftIndex - rightIndex || left.localeCompare(right);
  });
}

function normalizeDependencyIds(subTask: SubTaskSpec, knownIds: Set<string>) {
  return uniqueStrings(subTask.dependencies).filter((dependencyId) =>
    dependencyId !== subTask.id && knownIds.has(dependencyId)
  );
}

function topologicallyOrderSubtasks(subTasks: SubTaskSpec[], preferredOrder: string[]) {
  const orderIndex = new Map(preferredOrder.map((id, index) => [id, index]));
  const dependents = new Map<string, string[]>();
  const indegree = new Map<string, number>();

  for (const subTask of subTasks) {
    indegree.set(subTask.id, subTask.dependencies.length);
    for (const dependencyId of subTask.dependencies) {
      const bucket = dependents.get(dependencyId) ?? [];
      bucket.push(subTask.id);
      dependents.set(dependencyId, bucket);
    }
  }

  const ready = sortIdsByOrder(
    subTasks
      .filter((subTask) => (indegree.get(subTask.id) ?? 0) === 0)
      .map((subTask) => subTask.id),
    preferredOrder
  );
  const orderedIds: string[] = [];

  while (ready.length > 0) {
    const nextId = ready.shift();
    if (!nextId) {
      break;
    }

    orderedIds.push(nextId);
    for (const dependentId of sortIdsByOrder(dependents.get(nextId) ?? [], preferredOrder)) {
      const remaining = (indegree.get(dependentId) ?? 0) - 1;
      indegree.set(dependentId, remaining);
      if (remaining === 0) {
        ready.push(dependentId);
        ready.sort((left, right) => {
          const leftIndex = orderIndex.get(left) ?? Number.MAX_SAFE_INTEGER;
          const rightIndex = orderIndex.get(right) ?? Number.MAX_SAFE_INTEGER;
          return leftIndex - rightIndex || left.localeCompare(right);
        });
      }
    }
  }

  const unresolvedIds = sortIdsByOrder(
    subTasks
      .map((subTask) => subTask.id)
      .filter((id) => !orderedIds.includes(id)),
    preferredOrder
  );

  return {
    orderedIds: [...orderedIds, ...unresolvedIds],
    hasCycle: unresolvedIds.length > 0
  };
}

export function normalizeTaskSpec(taskSpec: TaskSpec, input: TaskInput): TaskSpec {
  const normalizedSubtasks = taskSpec.subTasks
    .filter((subTask) => subTask.fileScope.length > 0)
    .map((subTask) => ({
      ...subTask,
      localVerificationCommands: subTask.localVerificationCommands.filter(
        (command) => !input.globalTestCommands.includes(command.trim())
      )
    }));

  const knownIds = new Set(normalizedSubtasks.map((subTask) => subTask.id));
  const fallbackOrder = uniqueStrings([
    ...taskSpec.integrationOrder.filter((id) => knownIds.has(id)),
    ...normalizedSubtasks.map((subTask) => subTask.id)
  ]);

  const subTasksWithDependencies = normalizedSubtasks.map((subTask) => ({
    ...subTask,
    dependencies: normalizeDependencyIds(subTask, knownIds)
  }));

  const initialOrder = topologicallyOrderSubtasks(subTasksWithDependencies, fallbackOrder);
  let finalizedSubtasks = subTasksWithDependencies;
  let normalizedOrder = initialOrder.orderedIds;
  let cycleNote: string | undefined;

  if (initialOrder.hasCycle) {
    const orderIndex = new Map(fallbackOrder.map((id, index) => [id, index]));
    finalizedSubtasks = subTasksWithDependencies.map((subTask) => ({
      ...subTask,
      dependencies: subTask.dependencies.filter((dependencyId) => {
        const dependencyIndex = orderIndex.get(dependencyId) ?? Number.MAX_SAFE_INTEGER;
        const currentIndex = orderIndex.get(subTask.id) ?? Number.MAX_SAFE_INTEGER;
        return dependencyIndex < currentIndex;
      })
    }));

    normalizedOrder = topologicallyOrderSubtasks(finalizedSubtasks, fallbackOrder).orderedIds;
    cycleNote =
      "Control-plane normalization detected cyclic or unstable dependency edges and dropped the unstable edges to keep the subtask graph executable.";
  }

  return {
    ...taskSpec,
    subTasks: finalizedSubtasks,
    integrationOrder: normalizedOrder.length > 0 ? normalizedOrder : fallbackOrder,
    managerNotes: [
      ...taskSpec.managerNotes,
      "Control-plane normalization removed integration-only subtasks from worker execution.",
      "Control-plane normalization removed global test commands from local worker verification.",
      "Control-plane normalization enforces a dependency-safe integration order."
    ].concat(cycleNote ? [cycleNote] : [])
  };
}

function applyEscalationPlan(subTask: SubTaskSpec, plan: BlockedEscalationPlan): SubTaskSpec {
  return {
    ...subTask,
    objective: plan.updatedObjective?.trim() ? plan.updatedObjective : subTask.objective,
    contextFiles: uniqueStrings([...subTask.contextFiles, ...plan.additionalContextFiles]),
    acceptanceCriteria: uniqueStrings([...subTask.acceptanceCriteria, ...plan.additionalAcceptanceCriteria]),
    localVerificationCommands: uniqueStrings([
      ...subTask.localVerificationCommands,
      ...plan.additionalLocalVerificationCommands
    ])
  };
}

interface RunPaths {
  taskInputPath: string;
  taskSpecPath: string;
  managerPlanTurnPath: string;
  finalVerdictPath: string;
  managerFinalTurnPath: string;
  globalTestReportPath: string;
}

function buildRunPaths(outputDir: string, integrationDir: string): RunPaths {
  return {
    taskInputPath: path.join(outputDir, "task-input.json"),
    taskSpecPath: path.join(outputDir, "task-spec.json"),
    managerPlanTurnPath: path.join(outputDir, "manager-taskspec-turn.json"),
    finalVerdictPath: path.join(outputDir, "final-verdict.json"),
    managerFinalTurnPath: path.join(outputDir, "manager-final-turn.json"),
    globalTestReportPath: path.join(integrationDir, "global-test-report.json")
  };
}

async function runCommands(scope: "local" | "global", commands: string[], cwd: string): Promise<TestReport> {
  if (commands.length === 0) {
    return { scope, status: "skipped", commands: [] };
  }

  const results = [];
  for (const command of commands) {
    results.push(await runShellCommand(command, cwd));
  }

  return {
    scope,
    status: results.every((result) => result.exitCode === 0) ? "passed" : "failed",
    commands: results
  };
}

function createSkippedTestReport(scope: "local" | "global", reason: string): TestReport {
  return {
    scope,
    status: "skipped",
    commands: [
      {
        command: reason,
        cwd: "",
        exitCode: 0,
        stdout: "",
        stderr: "",
        durationMs: 0
      }
    ]
  };
}

async function runWithConcurrency<T>(items: T[], limit: number, worker: (item: T) => Promise<void>) {
  const queue = [...items];
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (queue.length > 0) {
      const next = queue.shift();
      if (!next) {
        return;
      }
      await worker(next);
    }
  });

  await Promise.all(runners);
}

function resolveSubtaskDirFromState(subTask: SubTaskSpec, state: SubTaskRunState) {
  const artifactPath =
    state.workerReportPath ??
    state.patchPath ??
    state.testReportPath ??
    state.reviewVerdictPath ??
    state.failureReportPath;

  if (artifactPath) {
    return path.dirname(artifactPath);
  }

  if (state.worktreeLease?.worktreePath) {
    const outputDir = path.dirname(path.dirname(state.worktreeLease.worktreePath));
    return path.join(outputDir, "subtasks", subTask.id);
  }

  throw new Error(`Subtask ${subTask.id} is missing persisted paths needed for resume.`);
}

function resolveWorkerReportPath(subTask: SubTaskSpec, state: SubTaskRunState) {
  return state.workerReportPath ?? path.join(resolveSubtaskDirFromState(subTask, state), "worker-report.json");
}

function resolvePatchPath(subTask: SubTaskSpec, state: SubTaskRunState) {
  return state.patchPath ?? path.join(resolveSubtaskDirFromState(subTask, state), "patch.diff");
}

function resolveTestReportPath(subTask: SubTaskSpec, state: SubTaskRunState) {
  return state.testReportPath ?? path.join(resolveSubtaskDirFromState(subTask, state), "test-report.json");
}

function resolveWorktreePath(subTask: SubTaskSpec, state: SubTaskRunState) {
  if (state.worktreeLease?.worktreePath) {
    return state.worktreeLease.worktreePath;
  }

  const subtaskDir = resolveSubtaskDirFromState(subTask, state);
  const outputDir = path.dirname(path.dirname(subtaskDir));
  return path.join(outputDir, "worktrees", subTask.id);
}

async function hasPersistedExecutionArtifacts(subTask: SubTaskSpec, state: SubTaskRunState) {
  const workerReportPath = resolveWorkerReportPath(subTask, state);
  const patchPath = resolvePatchPath(subTask, state);
  const testReportPath = resolveTestReportPath(subTask, state);
  const [hasWorkerReport, hasPatch, hasTestReport] = await Promise.all([
    pathExists(workerReportPath),
    pathExists(patchPath),
    pathExists(testReportPath)
  ]);

  return hasWorkerReport && hasPatch && hasTestReport;
}

async function loadExecutionResultFromState(
  subTask: SubTaskSpec,
  state: SubTaskRunState
): Promise<SubTaskExecutionResult> {
  const workerReportPath = resolveWorkerReportPath(subTask, state);
  const patchPath = resolvePatchPath(subTask, state);
  const testReportPath = resolveTestReportPath(subTask, state);
  const workerReport = await readJson<WorkerReport>(workerReportPath);
  const testReport = await readJson<TestReport>(testReportPath);
  const subtaskDir = resolveSubtaskDirFromState(subTask, state);

  return {
    subTask,
    subtaskDir,
    worktreePath: resolveWorktreePath(subTask, state),
    workerReport,
    patchBundle: {
      changedFiles: state.changedFiles,
      patchPath,
      isEmpty: state.changedFiles.length === 0
    },
    testReport,
    repairAttempts: state.repairAttempts,
    status: testReport.status === "passed" ? "completed" : "failed"
  };
}

async function loadReviewedResultFromState(
  subTask: SubTaskSpec,
  state: SubTaskRunState
): Promise<ReviewedSubTaskResult> {
  if (!state.reviewVerdictPath) {
    throw new Error(`Subtask ${subTask.id} is missing review verdict for resume.`);
  }

  const execution = await loadExecutionResultFromState(subTask, state);
  const reviewVerdict = await readJson<ReviewVerdict>(state.reviewVerdictPath);
  return { ...execution, reviewVerdict };
}

export class MultiCodexOrchestrator {
  async run(rawInput: TaskInput): Promise<RunSummary> {
    const input = normalizeTaskInput(rawInput);
    const runtimeOptions = buildRuntimeOptions(input);
    const repoPath = path.resolve(input.repoPath);
    const runId = createRunId(input.goal);
    const outputDir = path.resolve(input.outputRoot ?? path.join(process.cwd(), "runs"), runId);
    const subtasksDir = path.join(outputDir, "subtasks");
    const worktreesRoot = path.join(outputDir, "worktrees");
    const integrationDir = path.join(outputDir, "integration");
    const paths = buildRunPaths(outputDir, integrationDir);

    await ensureDir(outputDir);
    await ensureDir(subtasksDir);
    await ensureDir(worktreesRoot);
    await ensureDir(integrationDir);

    const stateStore = RunStateStore.create({
      runId,
      goal: input.goal,
      repoPath,
      outputDir
    });
    await stateStore.init();

    try {
      await ensureGitRepo(repoPath);
      const baseCommit = await resolveBaseCommit(repoPath, input.baseRef);
      await writeTaskInput(outputDir, input);
      await stateStore.markPlanning(baseCommit, paths.taskInputPath);
      return await this.continueRun({
        input,
        runtimeOptions,
        repoPath,
        outputDir,
        subtasksDir,
        worktreesRoot,
        integrationDir,
        baseCommit,
        paths,
        stateStore
      });
    } catch (error) {
      const message = error instanceof Error ? error.stack ?? error.message : String(error);
      await stateStore.fail(message);
      throw error;
    }
  }

  async resume(runStatePathOrDir: string): Promise<RunSummary> {
    const resolved = path.resolve(runStatePathOrDir);
    const statePath = resolved.endsWith(".json") ? resolved : path.join(resolved, "run-state.json");
    const stateStore = await RunStateStore.load(statePath);
    const state = stateStore.snapshot();

    if (!state.taskInputPath) {
      throw new Error(`Run state is missing taskInputPath: ${statePath}`);
    }

    const input = normalizeTaskInput(await readJson<TaskInput>(state.taskInputPath));
    const runtimeOptions = buildRuntimeOptions(input);
    const repoPath = state.repoPath;
    const outputDir = state.outputDir;
    const subtasksDir = path.join(outputDir, "subtasks");
    const worktreesRoot = path.join(outputDir, "worktrees");
    const integrationDir = path.join(outputDir, "integration");
    const paths = buildRunPaths(outputDir, integrationDir);

    if (state.status === "completed") {
      return this.loadCompletedRun(state, input);
    }

    try {
      await ensureGitRepo(repoPath);
      const baseCommit = state.baseCommit ?? (await resolveBaseCommit(repoPath, input.baseRef));
      await stateStore.markPlanning(baseCommit, state.taskInputPath);

      return await this.continueRun({
        input,
        runtimeOptions,
        repoPath,
        outputDir,
        subtasksDir,
        worktreesRoot,
        integrationDir,
        baseCommit,
        paths,
        stateStore
      });
    } catch (error) {
      const message = error instanceof Error ? error.stack ?? error.message : String(error);
      await stateStore.fail(message);
      throw error;
    }
  }

  private async continueRun(args: {
    input: TaskInput;
    runtimeOptions: RuntimeOptions;
    repoPath: string;
    outputDir: string;
    subtasksDir: string;
    worktreesRoot: string;
    integrationDir: string;
    baseCommit: string;
    paths: RunPaths;
    stateStore: RunStateStore;
  }): Promise<RunSummary> {
    const { input, runtimeOptions, repoPath, outputDir, subtasksDir, worktreesRoot, integrationDir, baseCommit, paths, stateStore } = args;
    const state = stateStore.snapshot();
    const managerThread = state.managerThreadId
      ? resumeManagerThread(runtimeOptions, state.managerThreadId, repoPath, [outputDir])
      : createManagerThread(runtimeOptions, repoPath, [outputDir]);

    let taskSpec: TaskSpec;
    if (state.taskSpecPath && (await pathExists(state.taskSpecPath))) {
      taskSpec = await readJson<TaskSpec>(state.taskSpecPath);
      await stateStore.recordManagerThread(managerThread.id, undefined, state.taskSpecPath);
    } else {
      const managerPrompt = [
        "You are the manager Codex for a multi-agent software engineering system.",
        "You own the full repository and the full user task.",
        "Inspect the repository and produce a TaskSpec JSON plan.",
        "",
        "Rules:",
        "- Create module-aligned subtasks.",
        "- A subtask should usually stay inside one module boundary.",
        "- Keep file scopes explicit and minimally overlapping.",
        "- Each subtask must be independently patchable.",
        "- Encode subtask dependencies explicitly with subtask ids in `dependencies`.",
        "- Only add a dependency when a worker's deterministic local verification would need the upstream patch intent.",
        "- Each subtask must include local verification commands scoped to that subtask only.",
        "- Do not include the global test suite in localVerificationCommands.",
        "- Do not create a worker subtask for final integration; integration is handled by the control plane.",
        "- `integrationOrder` must be a dependency-safe order where every dependency appears before its dependents.",
        "- Prefer 2 to 4 subtasks unless the repository is too small.",
        "",
        `Goal: ${input.goal}`,
        "",
        "Acceptance Criteria:",
        markdownList(input.acceptanceCriteria),
        "",
        "Constraints:",
        markdownList(input.constraints),
        "",
        "Global Test Commands:",
        markdownList(input.globalTestCommands),
        "",
        `Base Commit: ${baseCommit}`
      ].join("\n");

      const planned = await runJson<TaskSpec>(managerThread, managerPrompt, taskSpecSchema, {
        onThreadStarted: async (threadId) => {
          await stateStore.recordManagerThread(threadId);
        }
      });
      taskSpec = normalizeTaskSpec(planned.data, input);
      await writeTaskSpec(outputDir, taskSpec);
      await writeJson(paths.managerPlanTurnPath, planned.turn);
      await stateStore.recordManagerThread(managerThread.id, paths.managerPlanTurnPath, paths.taskSpecPath);
    }

    for (const subTask of taskSpec.subTasks) {
      await stateStore.registerSubtask({
        id: subTask.id,
        title: subTask.title,
        fileScope: subTask.fileScope
      });
    }

    const orderedSubtasks = taskSpec.integrationOrder
      .map((id) => taskSpec.subTasks.find((subTask) => subTask.id === id))
      .filter((subTask): subTask is SubTaskSpec => Boolean(subTask));
    const reviewedById = new Map<string, ReviewedSubTaskResult>();

    for (const subTask of orderedSubtasks) {
      const subtaskState = stateStore.snapshot().subtasks[subTask.id];
      if (
        subtaskState &&
        ["approved", "rejected"].includes(subtaskState.status) &&
        subtaskState.reviewVerdictPath &&
        (await pathExists(subtaskState.reviewVerdictPath))
      ) {
        reviewedById.set(subTask.id, await loadReviewedResultFromState(subTask, subtaskState));
      }
    }

    while (reviewedById.size < orderedSubtasks.length) {
      const pending = orderedSubtasks.filter((subTask) => !reviewedById.has(subTask.id));
      const ready = pending.filter((subTask) =>
        subTask.dependencies.every((dependencyId) => reviewedById.get(dependencyId)?.reviewVerdict.status === "approved")
      );

      if (ready.length === 0) {
        const blockedByDependencies = pending.filter((subTask) =>
          subTask.dependencies.some((dependencyId) => reviewedById.get(dependencyId)?.reviewVerdict.status === "rejected")
        );

        if (blockedByDependencies.length === 0) {
          throw new Error(
            `No schedulable subtasks remain. Check the dependency graph in ${paths.taskSpecPath} for unresolved cycles.`
          );
        }

        for (const subTask of blockedByDependencies) {
          const rejected = await this.rejectSubtaskForRejectedDependencies({
            subTask,
            subtasksDir,
            stateStore,
            dependencyResults: subTask.dependencies
              .map((dependencyId) => reviewedById.get(dependencyId))
              .filter((result): result is ReviewedSubTaskResult => Boolean(result))
          });
          reviewedById.set(subTask.id, rejected);
        }
        continue;
      }

      const executionResults: SubTaskExecutionResult[] = [];
      await runWithConcurrency(ready, input.maxWorkers ?? 3, async (subTask) => {
        const subtaskState = stateStore.snapshot().subtasks[subTask.id];
        if (
          subtaskState &&
          (["reviewing", "approved", "rejected"].includes(subtaskState.status) ||
            subtaskState.worktreeLease?.status === "released") &&
          (await hasPersistedExecutionArtifacts(subTask, subtaskState))
        ) {
          executionResults.push(await loadExecutionResultFromState(subTask, subtaskState));
          return;
        }

        const dependencyPatchPaths = this.resolveDependencyPatchPaths(subTask, taskSpec, reviewedById);
        const result = await this.executeSubtask({
          input,
          runtimeOptions,
          managerThread,
          taskSpec,
          subTask,
          repoPath,
          baseCommit,
          outputDir,
          subtasksDir,
          worktreesRoot,
          stateStore,
          dependencyPatchPaths
        });
        executionResults.push(result);
      });

      for (const result of executionResults.sort((left, right) => left.subTask.id.localeCompare(right.subTask.id))) {
        const subtaskState = stateStore.snapshot().subtasks[result.subTask.id];
        if (
          subtaskState &&
          ["approved", "rejected"].includes(subtaskState.status) &&
          subtaskState.reviewVerdictPath &&
          (await pathExists(subtaskState.reviewVerdictPath))
        ) {
          reviewedById.set(result.subTask.id, await loadReviewedResultFromState(result.subTask, subtaskState));
          continue;
        }

        const reviewed = await this.reviewAndRepairSubtask({
          input,
          runtimeOptions,
          managerThread,
          taskSpec,
          result,
          repoPath,
          baseCommit,
          outputDir,
          subtasksDir,
          worktreesRoot,
          stateStore,
          dependencyPatchPaths: this.resolveDependencyPatchPaths(result.subTask, taskSpec, reviewedById)
        });
        reviewedById.set(reviewed.subTask.id, reviewed);
      }
    }

    const reviewedSubtasks = orderedSubtasks
      .map((subTask) => reviewedById.get(subTask.id))
      .filter((result): result is ReviewedSubTaskResult => Boolean(result));

    const approved = reviewedSubtasks.filter((result) => result.reviewVerdict.status === "approved");
    let globalTestReport: TestReport;
    const stateAfterReview = stateStore.snapshot();
    if (
      stateAfterReview.globalTestReportPath &&
      (await pathExists(stateAfterReview.globalTestReportPath)) &&
      stateAfterReview.status !== "reviewing" &&
      stateAfterReview.status !== "executing"
    ) {
      globalTestReport = await readJson<TestReport>(stateAfterReview.globalTestReportPath);
    } else {
      globalTestReport = await this.integrateAndTest({
        input,
        runtimeOptions,
        repoPath,
        baseCommit,
        outputDir,
        integrationDir,
        worktreesRoot,
        taskSpec,
        approved,
        stateStore
      });
      await writeTestReport(integrationDir, "global-test-report.json", globalTestReport);
      await stateStore.recordGlobalResult(paths.globalTestReportPath);
    }

    const finalState = stateStore.snapshot();
    if (finalState.finalVerdictPath && (await pathExists(finalState.finalVerdictPath))) {
      const finalVerdict = await readJson<FinalVerdict>(finalState.finalVerdictPath);
      if (finalState.status !== "completed") {
        await stateStore.complete(finalState.finalVerdictPath);
      }
      return {
        runId: finalState.runId,
        repoPath,
        baseCommit,
        outputDir,
        taskSpec,
        subtasks: reviewedSubtasks,
        globalTestReport,
        finalVerdict
      };
    }

    const finalPrompt = [
      "You are the manager Codex closing out a multi-agent engineering run.",
      "Review the task spec, the approved subtasks, and the global test result, then emit the final verdict JSON.",
      "",
      `Task Spec file: ${paths.taskSpecPath}`,
      `Integration test report: ${paths.globalTestReportPath}`,
      "",
      "Approved Subtasks:",
      markdownList(approved.map((item) => `${item.subTask.id}: ${item.subTask.title}`))
    ].join("\n");

    const finalTurn = await runJson<FinalVerdict>(managerThread, finalPrompt, finalVerdictSchema, {
      onThreadStarted: async (threadId) => {
        await stateStore.recordManagerThread(threadId);
      }
    });
    await writeJson(paths.finalVerdictPath, finalTurn.data);
    await writeJson(paths.managerFinalTurnPath, finalTurn.turn);
    await stateStore.recordManagerThread(managerThread.id, paths.managerFinalTurnPath);
    await stateStore.complete(paths.finalVerdictPath);

    return {
      runId: stateStore.snapshot().runId,
      repoPath,
      baseCommit,
      outputDir,
      taskSpec,
      subtasks: reviewedSubtasks,
      globalTestReport,
      finalVerdict: finalTurn.data
    };
  }

  private async loadCompletedRun(state: RunState, input: TaskInput): Promise<RunSummary> {
    if (!state.taskSpecPath || !state.globalTestReportPath || !state.finalVerdictPath || !state.baseCommit) {
      throw new Error(`Completed run ${state.runId} is missing persisted summary artifacts.`);
    }

    const taskSpec = await readJson<TaskSpec>(state.taskSpecPath);
    const subtasks: ReviewedSubTaskResult[] = [];
    for (const subTask of taskSpec.subTasks) {
      const subtaskState = state.subtasks[subTask.id];
      if (!subtaskState || !subtaskState.reviewVerdictPath) {
        continue;
      }
      subtasks.push(await loadReviewedResultFromState(subTask, subtaskState));
    }

    return {
      runId: state.runId,
      repoPath: state.repoPath,
      baseCommit: state.baseCommit,
      outputDir: state.outputDir,
      taskSpec,
      subtasks,
      globalTestReport: await readJson<TestReport>(state.globalTestReportPath),
      finalVerdict: await readJson<FinalVerdict>(state.finalVerdictPath)
    };
  }

  private resolveDependencyPatchPaths(
    subTask: SubTaskSpec,
    taskSpec: TaskSpec,
    reviewedById: Map<string, ReviewedSubTaskResult>
  ) {
    return taskSpec.integrationOrder
      .filter((subTaskId) => subTask.dependencies.includes(subTaskId))
      .map((dependencyId) => reviewedById.get(dependencyId))
      .filter((result): result is ReviewedSubTaskResult => {
        if (!result) {
          return false;
        }

        return result.reviewVerdict.status === "approved" && !result.patchBundle.isEmpty;
      })
      .map((result) => result.patchBundle.patchPath);
  }

  private async rejectSubtaskForRejectedDependencies(args: {
    subTask: SubTaskSpec;
    subtasksDir: string;
    stateStore: RunStateStore;
    dependencyResults: ReviewedSubTaskResult[];
  }): Promise<ReviewedSubTaskResult> {
    const { subTask, subtasksDir, stateStore, dependencyResults } = args;
    const subtaskDir = path.join(subtasksDir, subTask.id);
    const patchPath = path.join(subtaskDir, "patch.diff");
    const workerReportPath = path.join(subtaskDir, "worker-report.json");
    const testReportPath = path.join(subtaskDir, "test-report.json");
    const reviewVerdictPath = path.join(subtaskDir, "review-verdict.json");
    const rejectedDependencies = dependencyResults
      .filter((result) => result.reviewVerdict.status === "rejected")
      .map((result) => `${result.subTask.id}: ${result.reviewVerdict.reason}`);
    const repairAttempts = stateStore.snapshot().subtasks[subTask.id]?.repairAttempts ?? 0;

    await ensureDir(subtaskDir);
    await writeText(patchPath, "");

    const workerReport: WorkerReport = {
      status: "blocked",
      summary: `Skipped because dependency subtasks were not approved: ${rejectedDependencies.join(" | ")}`,
      changedFiles: [],
      testsRun: [],
      risks: rejectedDependencies,
      followUp: ["Repair the rejected dependencies, then rerun this dependent subtask."]
    };
    const testReport = createSkippedTestReport(
      "local",
      `Skipped deterministic verification because dependency subtasks were rejected: ${rejectedDependencies.join(" | ")}`
    );
    const reviewVerdict: ReviewVerdict = {
      status: "rejected",
      reason: "The subtask could not run because one or more declared dependencies were rejected.",
      scopeCompliance: true,
      concerns: rejectedDependencies,
      nextActions: ["Repair the rejected dependencies before rescheduling this subtask."]
    };

    await writeWorkerArtifacts(subtaskDir, workerReport, {
      synthetic: true,
      reason: "dependency-rejected",
      subTaskId: subTask.id
    });
    await writeTestReport(subtaskDir, "test-report.json", testReport);
    await writeReviewVerdict(subtaskDir, reviewVerdict);
    await stateStore.recordSubtaskArtifacts({
      subTaskId: subTask.id,
      workerReportPath,
      patchPath,
      changedFiles: [],
      testReportPath,
      repairAttempts,
      workerThreadId: stateStore.snapshot().subtasks[subTask.id]?.workerThreadId
    });
    await stateStore.recordReviewOutcome(subTask.id, reviewVerdictPath, "rejected");

    return {
      subTask,
      subtaskDir,
      worktreePath: path.join(path.dirname(subtasksDir), "worktrees", subTask.id),
      workerReport,
      patchBundle: {
        changedFiles: [],
        patchPath,
        isEmpty: true
      },
      testReport,
      repairAttempts,
      status: "failed",
      reviewVerdict
    };
  }

  private async reviewAndRepairSubtask(args: {
    input: TaskInput;
    runtimeOptions: RuntimeOptions;
    managerThread: ReturnType<typeof createManagerThread>;
    taskSpec: TaskSpec;
    result: SubTaskExecutionResult;
    repoPath: string;
    baseCommit: string;
    outputDir: string;
    subtasksDir: string;
    worktreesRoot: string;
    stateStore: RunStateStore;
    dependencyPatchPaths: string[];
  }): Promise<ReviewedSubTaskResult> {
    const {
      input,
      runtimeOptions,
      managerThread,
      taskSpec,
      result,
      repoPath,
      baseCommit,
      outputDir,
      subtasksDir,
      worktreesRoot,
      stateStore,
      dependencyPatchPaths
    } = args;
    const reviewVerdictPath = path.join(result.subtaskDir, "review-verdict.json");
    let current = result;

    while (true) {
      const verdict = await this.reviewSubtask(managerThread, outputDir, current, stateStore);
      await writeReviewVerdict(current.subtaskDir, verdict);
      await stateStore.recordReviewVerdict(current.subTask.id, reviewVerdictPath);

      if (verdict.status === "approved" || verdict.status === "rejected") {
        await stateStore.recordReviewOutcome(current.subTask.id, reviewVerdictPath, verdict.status);
        return { ...current, reviewVerdict: verdict };
      }

      if (current.repairAttempts >= (input.maxRepairAttempts ?? 1)) {
        const exhaustedVerdict: ReviewVerdict = {
          ...verdict,
          status: "rejected",
          reason: `${verdict.reason} Review-requested repair budget is exhausted.`,
          concerns: uniqueStrings([
            ...verdict.concerns,
            "Manager requested another repair pass but the shared repair-attempt budget is already exhausted."
          ]),
          nextActions: uniqueStrings([
            ...verdict.nextActions,
            "Increase maxRepairAttempts or reduce the subtask scope before rerunning."
          ])
        };
        await writeReviewVerdict(current.subtaskDir, exhaustedVerdict);
        await stateStore.recordReviewOutcome(current.subTask.id, reviewVerdictPath, "rejected");
        return { ...current, reviewVerdict: exhaustedVerdict };
      }

      const existingRepairThreadId = stateStore.snapshot().subtasks[current.subTask.id]?.repairThreadIds.at(-1);
      await stateStore.markRepairing(current.subTask.id, {
        repairThreadId: existingRepairThreadId,
        lastError: verdict.reason,
        repairAttempts: current.repairAttempts + 1,
        repairContext: "manager_review"
      });

      current = await this.executeSubtask({
        input,
        runtimeOptions,
        managerThread,
        taskSpec,
        subTask: current.subTask,
        repoPath,
        baseCommit,
        outputDir,
        subtasksDir,
        worktreesRoot,
        stateStore,
        dependencyPatchPaths
      });
    }
  }

  private async executeSubtask(args: {
    input: TaskInput;
    runtimeOptions: RuntimeOptions;
    managerThread: ReturnType<typeof createManagerThread>;
    taskSpec: TaskSpec;
    subTask: SubTaskSpec;
    repoPath: string;
    baseCommit: string;
    outputDir: string;
    subtasksDir: string;
    worktreesRoot: string;
    stateStore: RunStateStore;
    dependencyPatchPaths: string[];
  }): Promise<SubTaskExecutionResult> {
    const {
      input,
      runtimeOptions,
      managerThread,
      taskSpec,
      subTask,
      repoPath,
      baseCommit,
      outputDir,
      subtasksDir,
      worktreesRoot,
      stateStore,
      dependencyPatchPaths
    } = args;
    const subtaskDir = path.join(subtasksDir, subTask.id);
    const worktreePath = path.join(worktreesRoot, subTask.id);
    const leaseId = `${subTask.id}:worker`;
    const subtaskState = stateStore.snapshot().subtasks[subTask.id];
    const existingLease = subtaskState?.worktreeLease;
    const existingRepairThreadId = subtaskState?.repairThreadIds.at(-1);
    const repairMode = subtaskState?.status === "repairing";
    const resumingRepair = repairMode && Boolean(existingRepairThreadId);
    const repairContext = subtaskState?.repairContext ?? "verification_failure";
    const workerReportPath = path.join(subtaskDir, "worker-report.json");
    const blockedReportPath = path.join(subtaskDir, "blocked-report.json");
    const escalationPlanPath = path.join(subtaskDir, "escalation-plan.json");
    const patchPath = path.join(subtaskDir, "patch.diff");
    const testReportPath = path.join(subtaskDir, "test-report.json");
    const failureReportPath = path.join(subtaskDir, "failure-report.json");
    const resumingBlocked = subtaskState?.status === "blocked" && (await pathExists(workerReportPath));

    try {
      await ensureDir(subtaskDir);
      if (!existingLease || !(await pathExists(existingLease.worktreePath))) {
        await createDetachedWorktree(repoPath, worktreePath, baseCommit);
        await stateStore.activateLease({
          leaseId,
          ownerId: subTask.id,
          role: "worker",
          worktreePath,
          baseCommit,
          status: "active",
          acquiredAt: new Date().toISOString(),
          cleanupPolicy: "retain"
        });
      } else if (existingLease.status !== "active") {
        await stateStore.activateLease({
          ...existingLease,
          status: "active",
          acquiredAt: existingLease.acquiredAt,
          releasedAt: undefined
        });
      }

      let activeSubTask: SubTaskSpec = { ...subTask };
      let activeManagerNotes = [...taskSpec.managerNotes];
      let persistedWorkerThreadId = subtaskState?.workerThreadId;
      let blockedEscalationAttempts = subtaskState?.blockedEscalationAttempts ?? 0;
      let repairAttempts = subtaskState?.repairAttempts ?? 0;
      let pendingEscalationPlan =
        subtaskState?.status === "blocked" &&
        subtaskState.escalationPlanPath &&
        (await pathExists(subtaskState.escalationPlanPath))
          ? await readJson<BlockedEscalationPlan>(subtaskState.escalationPlanPath)
          : undefined;
      let pendingPlanPreApplied = false;

      if (resumingBlocked && pendingEscalationPlan) {
        activeSubTask = applyEscalationPlan(activeSubTask, {
          ...pendingEscalationPlan,
          additionalLocalVerificationCommands: pendingEscalationPlan.additionalLocalVerificationCommands.filter(
            (command) => !input.globalTestCommands.includes(command.trim())
          )
        });
        activeManagerNotes = uniqueStrings([
          ...activeManagerNotes,
          `Blocked escalation: ${pendingEscalationPlan.reason}`,
          ...pendingEscalationPlan.managerNotes
        ]);
        pendingPlanPreApplied = true;
      }

      const writeEffectiveWorkOrder = async () => {
        await writeWorkOrder(subtaskDir, activeSubTask, taskSpec, repoPath, {
          managerNotes: activeManagerNotes
        });
      };

      const refreshArtifacts = async () => {
        const patchText = await collectPatch(worktreePath, patchPath);
        const changedFiles = await listChangedFiles(worktreePath);
        const localTestReport = await this.runLocalVerificationWithDependencies({
          repoPath,
          baseCommit,
          worktreePath,
          worktreesRoot,
          subTaskId: subTask.id,
          commands: activeSubTask.localVerificationCommands,
          patchPath,
          patchIsEmpty: patchText.trim().length === 0,
          dependencyPatchPaths
        });
        await writeTestReport(subtaskDir, "test-report.json", localTestReport);
        await stateStore.recordSubtaskArtifacts({
          subTaskId: subTask.id,
          workerReportPath,
          patchPath,
          changedFiles,
          testReportPath,
          repairAttempts,
          workerThreadId: persistedWorkerThreadId
        });

        return { patchText, changedFiles, localTestReport };
      };

      if (repairMode) {
        await stateStore.markRepairing(subTask.id, {
          repairThreadId: existingRepairThreadId,
          lastError: subtaskState?.lastError,
          repairAttempts: subtaskState?.repairAttempts ?? 0,
          repairContext
        });
      } else if (!resumingBlocked) {
        await stateStore.markSubtaskRunning({
          subTaskId: subTask.id,
          title: subTask.title,
          fileScope: subTask.fileScope,
          workerThreadId: subtaskState?.workerThreadId
        });
      }

      await writeEffectiveWorkOrder();

      const executionThread = repairMode && existingRepairThreadId
        ? resumeWorkerThread(runtimeOptions, existingRepairThreadId, worktreePath, [subtaskDir])
        : persistedWorkerThreadId
        ? resumeWorkerThread(runtimeOptions, persistedWorkerThreadId, worktreePath, [subtaskDir])
        : createWorkerThread(runtimeOptions, worktreePath, [subtaskDir]);
      let patchText = "";
      let changedFiles: string[] = [];
      let localTestReport: TestReport = { scope: "local", status: "skipped", commands: [] };

      const runExecutionTurn = async (prompt: string) => {
        const turn = await runJson<WorkerReport>(
          executionThread,
          prompt,
          workerReportSchema,
          {
            onThreadStarted: async (threadId) => {
              if (repairMode) {
                await stateStore.markRepairing(subTask.id, {
                  repairThreadId: threadId,
                  lastError: subtaskState?.lastError,
                  repairAttempts,
                  repairContext
                });
                return;
              }

              persistedWorkerThreadId = threadId;
              await stateStore.markSubtaskRunning({
                subTaskId: subTask.id,
                title: activeSubTask.title,
                fileScope: activeSubTask.fileScope,
                workerThreadId: threadId
              });
            }
          }
        );

        if (!persistedWorkerThreadId && !repairMode) {
          persistedWorkerThreadId = executionThread.id ?? undefined;
        }

        if (!repairMode) {
          await stateStore.markSubtaskRunning({
            subTaskId: subTask.id,
            title: activeSubTask.title,
            fileScope: activeSubTask.fileScope,
            workerThreadId: persistedWorkerThreadId
          });
        }

        await writeWorkerArtifacts(subtaskDir, turn.data, turn.turn);
        return turn.data;
      };

      const initialPrompt = repairMode
        ? repairContext === "manager_review"
          ? [
              "Continue the active manager-requested repair attempt for this subtask.",
              "Read the work order, review verdict, current worker report, and local test report.",
              "Repair only the manager's stated concerns without expanding scope.",
              "",
              `Work order: ${path.join(subtaskDir, "work-order.md")}`,
              `Review verdict: ${path.join(subtaskDir, "review-verdict.md")}`,
              `Worker report: ${path.join(subtaskDir, "worker-report.json")}`,
              `Local test report: ${path.join(subtaskDir, "test-report.json")}`,
              "",
              "Return a JSON WorkerReport."
            ].join("\n")
          : [
              "Continue the active repair attempt for this subtask from the existing thread context.",
              "Use the work order and current failure report to finish the repair without expanding scope.",
              "",
              `Work order: ${path.join(subtaskDir, "work-order.md")}`,
              `Failure report: ${path.join(subtaskDir, "failure-report.md")}`,
              "",
              "Return a JSON WorkerReport."
            ].join("\n")
        : persistedWorkerThreadId
        ? [
            "Continue the previously assigned worker subtask from the existing thread context.",
            "Finish any incomplete work, stay inside the original file scope, and return a JSON WorkerReport.",
            "",
            `Work order document: ${path.join(subtaskDir, "work-order.md")}`
          ].join("\n")
        : [
            "You are a worker Codex in a manager-worker multi-agent engineering system.",
            "Read the work order document and complete only the assigned subtask.",
            "Work only inside the declared file scope unless you are blocked and need to report it.",
            "Keep changes minimal, patch-oriented, and local to the module boundary.",
            "Run local verification commands if helpful, but the control plane will also run deterministic verification.",
            "",
            `Work order document: ${path.join(subtaskDir, "work-order.md")}`,
            "",
            "Return a JSON WorkerReport."
          ].join("\n");

      let currentWorkerReport =
        resumingBlocked
          ? await readJson<WorkerReport>(workerReportPath)
          : await runExecutionTurn(initialPrompt);

      ({ patchText, changedFiles, localTestReport } = await refreshArtifacts());

      while (currentWorkerReport.status === "blocked") {
        const blockedReport: BlockedReport = {
          subTaskId: subTask.id,
          workerReport: currentWorkerReport,
          changedFiles,
          patchPath,
          testReport: localTestReport
        };

        await writeBlockedReport(subtaskDir, blockedReport);
        await stateStore.markBlocked(subTask.id, blockedReportPath, currentWorkerReport.summary);

        let plan = pendingEscalationPlan;
        if (!plan) {
          if (blockedEscalationAttempts >= (input.maxBlockedEscalations ?? 1)) {
            break;
          }

          blockedEscalationAttempts += 1;
          plan = await this.escalateBlockedSubtask({
            managerThread,
            input,
            outputDir,
            subTask: activeSubTask,
            subtaskDir,
            blockedReport,
            stateStore,
            blockedEscalationAttempts
          });
        }
        pendingEscalationPlan = undefined;

        if (!plan || plan.action === "reject_subtask") {
          break;
        }

        if (!pendingPlanPreApplied) {
          activeSubTask = applyEscalationPlan(activeSubTask, {
            ...plan,
            additionalLocalVerificationCommands: plan.additionalLocalVerificationCommands.filter(
              (command) => !input.globalTestCommands.includes(command.trim())
            )
          });
          activeManagerNotes = uniqueStrings([
            ...activeManagerNotes,
            `Blocked escalation: ${plan.reason}`,
            ...plan.managerNotes
          ]);
        }
        pendingPlanPreApplied = false;
        await writeEffectiveWorkOrder();
        await stateStore.markSubtaskRunning({
          subTaskId: subTask.id,
          title: activeSubTask.title,
          fileScope: activeSubTask.fileScope,
          workerThreadId: persistedWorkerThreadId
        });

        currentWorkerReport = await runExecutionTurn(
          [
            "Continue the worker subtask after manager escalation.",
            "Read the updated work order, blocked report, and escalation plan, then unblock the task within the same file scope.",
            "",
            `Work order: ${path.join(subtaskDir, "work-order.md")}`,
            `Blocked report: ${blockedReportPath}`,
            `Escalation plan: ${escalationPlanPath}`,
            "",
            "Return a JSON WorkerReport."
          ].join("\n")
        );
        ({ patchText, changedFiles, localTestReport } = await refreshArtifacts());
      }

      if (currentWorkerReport.status === "blocked") {
        await stateStore.releaseLease(leaseId, "Worker remained blocked after escalation; lease retained for inspection.");
        return {
          subTask: activeSubTask,
          subtaskDir,
          worktreePath,
          workerReport: currentWorkerReport,
          patchBundle: {
            changedFiles,
            patchPath,
            isEmpty: patchText.trim().length === 0
          },
          testReport: localTestReport,
          repairAttempts,
          status: "failed"
        };
      }

      while (localTestReport.status === "failed" && repairAttempts < (input.maxRepairAttempts ?? 1)) {
        repairAttempts += 1;
        const failed = localTestReport.commands.find((item) => item.exitCode !== 0);
        const failedError = failed?.stderr || failed?.stdout;
        const failureReport: FailureReport = {
          subTaskId: subTask.id,
          failedCommand: failed?.command ?? "(unknown)",
          stdout: failed?.stdout ?? "",
          stderr: failed?.stderr ?? "",
          relatedFiles: changedFiles,
          hypothesis: "The local verification command failed after the worker change. Repair only the failing issue inside the declared file scope."
        };

        await writeFailureReport(subtaskDir, failureReport);
        await stateStore.recordFailureReport(subTask.id, failureReportPath, failedError);

        const lastRepairThreadId = stateStore.snapshot().subtasks[subTask.id]?.repairThreadIds.at(-1);
        await stateStore.markRepairing(subTask.id, {
          repairThreadId: lastRepairThreadId,
          lastError: failedError,
          repairAttempts,
          repairContext: "verification_failure"
        });
        const repairThread = lastRepairThreadId
          ? resumeWorkerThread(runtimeOptions, lastRepairThreadId, worktreePath, [subtaskDir])
          : createWorkerThread(runtimeOptions, worktreePath, [subtaskDir]);
        const repairPrompt = lastRepairThreadId
          ? [
              "Continue the existing repair attempt for this subtask.",
              "Use the failure report and current worktree state to finish the repair without expanding scope.",
              "",
              `Work order: ${path.join(subtaskDir, "work-order.md")}`,
              `Failure report: ${path.join(subtaskDir, "failure-report.md")}`
            ].join("\n")
          : [
              "You are the repair Codex for a failed worker subtask.",
              "Read the work order and the failure report, then repair only what is necessary to make local verification pass.",
              "Do not expand scope. Stay inside the original file scope.",
              "",
              `Work order: ${path.join(subtaskDir, "work-order.md")}`,
              `Failure report: ${path.join(subtaskDir, "failure-report.md")}`,
              "",
              "Return a JSON WorkerReport."
            ].join("\n");
        const repaired = await runJson<WorkerReport>(
          repairThread,
          repairPrompt,
          workerReportSchema,
          {
            onThreadStarted: async (threadId) => {
              await stateStore.markRepairing(subTask.id, {
                repairThreadId: threadId,
                lastError: failedError,
                repairAttempts,
                repairContext: "verification_failure"
              });
            }
          }
        );

        currentWorkerReport = repaired.data;
        await writeWorkerArtifacts(subtaskDir, repaired.data, repaired.turn);
        ({ patchText, changedFiles, localTestReport } = await refreshArtifacts());
      }

      await stateStore.releaseLease(leaseId, "Worker execution finished; lease retained for inspection.");

      return {
        subTask: activeSubTask,
        subtaskDir,
        worktreePath,
        workerReport: currentWorkerReport,
        patchBundle: {
          changedFiles,
          patchPath,
          isEmpty: patchText.trim().length === 0
        },
        testReport: localTestReport,
        repairAttempts,
        status: localTestReport.status === "passed" ? "completed" : "failed"
      };
    } catch (error) {
      const message = error instanceof Error ? error.stack ?? error.message : String(error);
      await stateStore.markSubtaskFailed(subTask.id, message);
      await stateStore.releaseLease(leaseId, "Lease released after subtask failure.");
      throw error;
    }
  }

  private async runLocalVerificationWithDependencies(args: {
    repoPath: string;
    baseCommit: string;
    worktreePath: string;
    worktreesRoot: string;
    subTaskId: string;
    commands: string[];
    patchPath: string;
    patchIsEmpty: boolean;
    dependencyPatchPaths: string[];
  }) {
    const {
      repoPath,
      baseCommit,
      worktreePath,
      worktreesRoot,
      subTaskId,
      commands,
      patchPath,
      patchIsEmpty,
      dependencyPatchPaths
    } = args;

    if (dependencyPatchPaths.length === 0) {
      return runCommands("local", commands, worktreePath);
    }

    const verificationWorktree = path.join(
      worktreesRoot,
      `_verify-${subTaskId}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
    );
    await createDetachedWorktree(repoPath, verificationWorktree, baseCommit);

    try {
      const preparationResults = [];

      for (const dependencyPatchPath of dependencyPatchPaths) {
        const applyResult = await tryApplyPatch(verificationWorktree, dependencyPatchPath);
        preparationResults.push(applyResult);
        if (applyResult.exitCode !== 0) {
          return {
            scope: "local" as const,
            status: "failed" as const,
            commands: preparationResults
          };
        }
      }

      if (!patchIsEmpty) {
        const applyOwnPatch = await tryApplyPatch(verificationWorktree, patchPath);
        preparationResults.push(applyOwnPatch);
        if (applyOwnPatch.exitCode !== 0) {
          return {
            scope: "local" as const,
            status: "failed" as const,
            commands: preparationResults
          };
        }
      }

      const commandReport = await runCommands("local", commands, verificationWorktree);
      return {
        scope: "local" as const,
        status: [...preparationResults, ...commandReport.commands].every((result) => result.exitCode === 0)
          ? commandReport.status
          : "failed",
        commands: [...preparationResults, ...commandReport.commands]
      };
    } finally {
      await removeWorktree(repoPath, verificationWorktree);
    }
  }

  private async escalateBlockedSubtask(args: {
    managerThread: ReturnType<typeof createManagerThread>;
    input: TaskInput;
    outputDir: string;
    subTask: SubTaskSpec;
    subtaskDir: string;
    blockedReport: BlockedReport;
    stateStore: RunStateStore;
    blockedEscalationAttempts: number;
  }) {
    const { managerThread, input, outputDir, subTask, subtaskDir, blockedReport, stateStore, blockedEscalationAttempts } = args;
    const escalated = await runJson<BlockedEscalationPlan>(
      managerThread,
      [
        "You are the manager Codex handling a blocked worker escalation.",
        "Review the blocked worker artifacts and decide whether to retry with tighter guidance or reject the subtask.",
        "Do not expand file scope. Keep the same subtask identity.",
        "If you retry, provide only the minimal extra context, acceptance criteria, verification commands, and manager notes needed to unblock the worker.",
        "",
        `Task spec: ${path.join(outputDir, "task-spec.json")}`,
        `Work order: ${path.join(subtaskDir, "work-order.md")}`,
        `Worker report: ${path.join(subtaskDir, "worker-report.json")}`,
        `Blocked report: ${path.join(subtaskDir, "blocked-report.json")}`,
        `Patch bundle: ${blockedReport.patchPath}`,
        `Local test report: ${path.join(subtaskDir, "test-report.json")}`,
        "",
        `Blocked escalation attempt: ${blockedEscalationAttempts}`,
        `Global test commands to exclude from local verification: ${input.globalTestCommands.join(" | ") || "(none)"}`
      ].join("\n"),
      blockedEscalationSchema,
      {
        onThreadStarted: async (threadId) => {
          await stateStore.recordManagerThread(threadId);
        }
      }
    );

    const plan: BlockedEscalationPlan = {
      ...escalated.data,
      additionalContextFiles: uniqueStrings(escalated.data.additionalContextFiles),
      additionalAcceptanceCriteria: uniqueStrings(escalated.data.additionalAcceptanceCriteria),
      additionalLocalVerificationCommands: uniqueStrings(
        escalated.data.additionalLocalVerificationCommands.filter(
          (command) => !input.globalTestCommands.includes(command.trim())
        )
      ),
      managerNotes: uniqueStrings(escalated.data.managerNotes)
    };

    await writeEscalationPlan(subtaskDir, plan);
    await stateStore.recordEscalationPlan(
      subTask.id,
      path.join(subtaskDir, "escalation-plan.json"),
      blockedEscalationAttempts
    );
    await stateStore.recordManagerThread(managerThread.id);
    return plan;
  }

  private async reviewSubtask(
    managerThread: ReturnType<typeof createManagerThread>,
    outputDir: string,
    result: SubTaskExecutionResult,
    stateStore: RunStateStore
  ): Promise<ReviewVerdict> {
    await stateStore.markReviewing(result.subTask.id);
    const scopeViolations = result.patchBundle.changedFiles.filter((file) => !inScope(file, result.subTask.fileScope));

    const reviewed = await runJson<ReviewVerdict>(
      managerThread,
      [
        "You are the manager Codex reviewing a worker subtask.",
        "Read the artifacts and decide whether the subtask should be approved, sent back for repair, or rejected.",
        "A subtask should be rejected if it violates file scope or if deterministic verification failed.",
        "",
        `Task spec: ${path.join(outputDir, "task-spec.json")}`,
        `Work order: ${path.join(result.subtaskDir, "work-order.md")}`,
        `Worker report: ${path.join(result.subtaskDir, "worker-report.json")}`,
        `Patch bundle: ${result.patchBundle.patchPath}`,
        `Local test report: ${path.join(result.subtaskDir, "test-report.json")}`,
        "",
        "Scope Violations:",
        markdownList(scopeViolations)
      ].join("\n"),
      reviewVerdictSchema
    );

    const verdict = reviewed.data;

    if (scopeViolations.length > 0) {
      verdict.status = "rejected";
      verdict.scopeCompliance = false;
      verdict.concerns = [...verdict.concerns, `Changed files outside FileScope: ${scopeViolations.join(", ")}`];
      verdict.nextActions = [...verdict.nextActions, "Re-split the task or tighten FileScope before rerunning."];
    }

    if (result.testReport.status !== "passed") {
      verdict.status = "rejected";
      verdict.concerns = [...verdict.concerns, "Deterministic local verification failed."];
      verdict.nextActions = [...verdict.nextActions, "Review the failure report and trigger a narrower repair task."];
    }

    if (result.workerReport.status === "blocked") {
      verdict.status = "rejected";
      verdict.concerns = [...verdict.concerns, "Worker remained blocked after manager escalation."];
      verdict.nextActions = [...verdict.nextActions, "Re-plan the task or split the module boundary more narrowly."];
    }

    return verdict;
  }

  private async resolvePatchConflict(args: {
    runtimeOptions: RuntimeOptions;
    input: TaskInput;
    outputDir: string;
    integrationDir: string;
    integrationWorktree: string;
    failedResult: ReviewedSubTaskResult;
    alreadyApplied: ReviewedSubTaskResult[];
    remaining: ReviewedSubTaskResult[];
    applyError: string;
    stateStore: RunStateStore;
  }) {
    const {
      runtimeOptions,
      input,
      outputDir,
      integrationDir,
      integrationWorktree,
      failedResult,
      alreadyApplied,
      remaining,
      applyError,
      stateStore
    } = args;

    const conflictReport: PatchConflictReport = {
      failedSubTaskId: failedResult.subTask.id,
      failedPatchPath: failedResult.patchBundle.patchPath,
      applyError,
      alreadyAppliedSubTaskIds: alreadyApplied.map((item) => item.subTask.id),
      remainingSubTaskIds: remaining.map((item) => item.subTask.id)
    };

    await writeConflictReport(integrationDir, conflictReport);
    await stateStore.recordIntegrationConflict(path.join(integrationDir, "conflict-report.json"));

    const resolverThread = stateStore.snapshot().integrationThreadId
      ? resumeWorkerThread(runtimeOptions, stateStore.snapshot().integrationThreadId!, integrationWorktree, [outputDir])
      : createWorkerThread(runtimeOptions, integrationWorktree, [outputDir]);

    const resolved = await runJson<ConflictResolutionReport>(
      resolverThread,
      [
        "You are the patch conflict resolver Codex for a multi-agent integration step.",
        "The current integration worktree already contains previously approved patches.",
        "Applying the next approved patch failed. Read the conflict report and manually integrate the intent of the failed patch into the current worktree.",
        "Do not revert already integrated subtasks. Keep the repair minimal and localized to the conflicting files unless a tiny adjacent change is required.",
        "Do not run broad refactors.",
        "",
        `Task spec: ${path.join(outputDir, "task-spec.json")}`,
        `Integration order: ${path.join(integrationDir, "integration-order.md")}`,
        `Conflict report: ${path.join(integrationDir, "conflict-report.md")}`,
        `Failed work order: ${path.join(path.dirname(failedResult.patchBundle.patchPath), "work-order.md")}`,
        `Failed worker report: ${path.join(path.dirname(failedResult.patchBundle.patchPath), "worker-report.json")}`,
        `Failed patch: ${failedResult.patchBundle.patchPath}`,
        "",
        `Global test commands (do not run here unless necessary): ${input.globalTestCommands.join(" | ") || "(none)"}`,
        "",
        "Return a JSON ConflictResolutionReport."
      ].join("\n"),
      conflictResolutionSchema,
      {
        onThreadStarted: async (threadId) => {
          await stateStore.recordIntegrationThread(threadId);
        }
      }
    );

    await writeConflictResolutionReport(integrationDir, resolved.data, resolved.turn);
    await stateStore.recordIntegrationThread(resolverThread.id);
    await stateStore.recordIntegrationConflict(
      path.join(integrationDir, "conflict-report.json"),
      path.join(integrationDir, "conflict-resolution-report.json")
    );

    return resolved.data;
  }

  private async integrateAndTest(args: {
    input: TaskInput;
    runtimeOptions: RuntimeOptions;
    repoPath: string;
    baseCommit: string;
    outputDir: string;
    integrationDir: string;
    worktreesRoot: string;
    taskSpec: TaskSpec;
    approved: ReviewedSubTaskResult[];
    stateStore: RunStateStore;
  }): Promise<TestReport> {
    const { input, runtimeOptions, repoPath, baseCommit, outputDir, integrationDir, worktreesRoot, taskSpec, approved, stateStore } = args;
    const integrationWorktree = path.join(worktreesRoot, "_integration");
    const integrationLeaseId = "_integration:lease";
    await createDetachedWorktree(repoPath, integrationWorktree, baseCommit);
    await stateStore.markIntegrating({
      leaseId: integrationLeaseId,
      ownerId: "_integration",
      role: "integration",
      worktreePath: integrationWorktree,
      baseCommit,
      status: "active",
      acquiredAt: new Date().toISOString(),
      cleanupPolicy: "retain"
    });
    await stateStore.recordIntegrationConflict(undefined, undefined);

    const ordered = taskSpec.integrationOrder
      .map((id) => approved.find((item) => item.subTask.id === id))
      .filter((item): item is ReviewedSubTaskResult => Boolean(item));

    await writeText(
      path.join(integrationDir, "integration-order.md"),
      `${ordered.map((item) => `- ${item.subTask.id}: ${item.subTask.title}`).join("\n")}\n`
    );

    for (let index = 0; index < ordered.length; index += 1) {
      const result = ordered[index];
      if (result.patchBundle.isEmpty) {
        continue;
      }

      const applyResult = await tryApplyPatch(integrationWorktree, result.patchBundle.patchPath);
      if (applyResult.exitCode === 0) {
        continue;
      }

      let resolved = false;
      let conflictAttempts = 0;

      while (!resolved && conflictAttempts < (input.maxConflictResolutionAttempts ?? 1)) {
        conflictAttempts += 1;
        const resolution = await this.resolvePatchConflict({
          runtimeOptions,
          input,
          outputDir,
          integrationDir,
          integrationWorktree,
          failedResult: result,
          alreadyApplied: ordered.slice(0, index),
          remaining: ordered.slice(index + 1),
          applyError: applyResult.stderr || applyResult.stdout || "Patch application failed.",
          stateStore
        });

        if (resolution.status === "resolved") {
          resolved = true;
          break;
        }

        if (conflictAttempts >= (input.maxConflictResolutionAttempts ?? 1)) {
          throw new Error(
            `Patch conflict resolver could not resolve ${result.subTask.id}: ${resolution.summary}`
          );
        }
      }

      if (!resolved) {
        throw new Error(`Failed to integrate patch for ${result.subTask.id}: ${applyResult.stderr}`);
      }
    }

    const report = await runCommands("global", input.globalTestCommands, integrationWorktree);
    await stateStore.releaseLease(integrationLeaseId, "Integration verification finished; lease retained for inspection.");
    return report;
  }
}
