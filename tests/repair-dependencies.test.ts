import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { MultiCodexOrchestrator, normalizeTaskSpec } from "../src/orchestrator.js";
import { ensureDir } from "../src/fs-utils.js";
import { collectPatch, createDetachedWorktree, resolveBaseCommit } from "../src/git.js";
import { runGit } from "../src/process-utils.js";
import { RunStateStore } from "../src/state-store.js";
import type {
  ReviewVerdict,
  SubTaskExecutionResult,
  SubTaskSpec,
  TaskInput,
  TaskSpec,
  WorkerReport
} from "../src/types.js";

function buildTaskInput(repoPath: string): TaskInput {
  return {
    repoPath,
    goal: "Regression test",
    acceptanceCriteria: [],
    constraints: [],
    globalTestCommands: [],
    maxRepairAttempts: 2
  };
}

test("normalizeTaskSpec enforces a dependency-safe integration order", () => {
  const spec: TaskSpec = {
    taskSummary: "Cycle normalization fixture",
    repoContext: {
      summary: "Three subtasks with an unstable cycle between engine-core and input-layer.",
      keyModules: ["src/core.js", "src/input.js", "src/demo.js"],
      architectureNotes: [],
      risks: []
    },
    subTasks: [
      {
        id: "engine-core",
        title: "Engine core",
        objective: "Build the engine core.",
        moduleBoundary: "core",
        fileScope: ["src/core.js"],
        contextFiles: ["src/core.js"],
        localVerificationCommands: ["node --test test/core.test.js"],
        acceptanceCriteria: ["Core module exports a stable update loop."],
        dependencies: ["input-layer"]
      },
      {
        id: "input-layer",
        title: "Input layer",
        objective: "Build the input layer.",
        moduleBoundary: "input",
        fileScope: ["src/input.js"],
        contextFiles: ["src/input.js"],
        localVerificationCommands: ["node --test test/input.test.js"],
        acceptanceCriteria: ["Input module exports a stable key snapshot."],
        dependencies: ["engine-core"]
      },
      {
        id: "demo-scene",
        title: "Demo scene",
        objective: "Build the demo scene.",
        moduleBoundary: "demo",
        fileScope: ["src/demo.js"],
        contextFiles: ["src/demo.js"],
        localVerificationCommands: ["node --test test/demo.test.js"],
        acceptanceCriteria: ["Demo scene can boot from engine and input modules."],
        dependencies: ["input-layer"]
      }
    ],
    integrationOrder: ["engine-core", "input-layer", "demo-scene"],
    managerNotes: []
  };

  const normalized = normalizeTaskSpec(spec, buildTaskInput("F:/fake/repo"));
  const engineCore = normalized.subTasks.find((subTask) => subTask.id === "engine-core");
  const inputLayer = normalized.subTasks.find((subTask) => subTask.id === "input-layer");

  assert.deepEqual(normalized.integrationOrder, ["engine-core", "input-layer", "demo-scene"]);
  assert.deepEqual(engineCore?.dependencies, []);
  assert.deepEqual(inputLayer?.dependencies, ["engine-core"]);
  assert.match(
    normalized.managerNotes.join("\n"),
    /dependency-safe integration order|cyclic or unstable dependency edges/
  );
});

test("reviewAndRepairSubtask loops manager-requested repairs until approval", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "codex-review-repair-"));

  try {
    const runDir = path.join(tempRoot, "run");
    const subtasksDir = path.join(runDir, "subtasks");
    const worktreesRoot = path.join(runDir, "worktrees");
    const subtaskDir = path.join(subtasksDir, "engine-core");
    await ensureDir(subtaskDir);
    await ensureDir(worktreesRoot);

    const stateStore = RunStateStore.create({
      runId: "review-repair",
      goal: "Exercise the manager review repair loop",
      repoPath: tempRoot,
      outputDir: runDir
    });
    await stateStore.init();
    await stateStore.registerSubtask({
      id: "engine-core",
      title: "Engine core",
      fileScope: ["src/core.js"]
    });

    const subTask: SubTaskSpec = {
      id: "engine-core",
      title: "Engine core",
      objective: "Stabilize the engine core module.",
      moduleBoundary: "core",
      fileScope: ["src/core.js"],
      contextFiles: ["src/core.js"],
      localVerificationCommands: ["node --test test/core.test.js"],
      acceptanceCriteria: ["Engine core exposes a stable fixed-step loop."],
      dependencies: []
    };
    const taskSpec: TaskSpec = {
      taskSummary: "Review repair fixture",
      repoContext: {
        summary: "Single-subtask fixture.",
        keyModules: ["src/core.js"],
        architectureNotes: [],
        risks: []
      },
      subTasks: [subTask],
      integrationOrder: [subTask.id],
      managerNotes: []
    };
    const initialWorkerReport: WorkerReport = {
      status: "completed",
      summary: "Implemented the engine core, but the manager wants a tighter public API.",
      changedFiles: ["src/core.js"],
      testsRun: ["node --test test/core.test.js"],
      risks: [],
      followUp: []
    };
    const initialResult: SubTaskExecutionResult = {
      subTask,
      subtaskDir,
      worktreePath: path.join(worktreesRoot, subTask.id),
      workerReport: initialWorkerReport,
      patchBundle: {
        changedFiles: ["src/core.js"],
        patchPath: path.join(subtaskDir, "patch.diff"),
        isEmpty: false
      },
      testReport: {
        scope: "local",
        status: "passed",
        commands: []
      },
      repairAttempts: 0,
      status: "completed"
    };

    const needsRepair: ReviewVerdict = {
      status: "needs_repair",
      reason: "The public API is broader than requested.",
      scopeCompliance: true,
      concerns: ["Expose only the fixed-step engine API."],
      nextActions: ["Tighten the exported API surface and rerun local verification."]
    };
    const approved: ReviewVerdict = {
      status: "approved",
      reason: "The public API is now narrow and aligned with the work order.",
      scopeCompliance: true,
      concerns: [],
      nextActions: []
    };

    const orchestrator = new MultiCodexOrchestrator();
    const internal = orchestrator as unknown as {
      reviewSubtask: (...args: unknown[]) => Promise<ReviewVerdict>;
      executeSubtask: (...args: unknown[]) => Promise<SubTaskExecutionResult>;
      reviewAndRepairSubtask(args: {
        input: TaskInput;
        runtimeOptions: object;
        managerThread: { id: string };
        taskSpec: TaskSpec;
        result: SubTaskExecutionResult;
        repoPath: string;
        baseCommit: string;
        outputDir: string;
        subtasksDir: string;
        worktreesRoot: string;
        stateStore: RunStateStore;
        dependencyPatchPaths: string[];
      }): Promise<{ reviewVerdict: ReviewVerdict; repairAttempts: number }>;
    };

    let reviewCalls = 0;
    let repairCalls = 0;
    internal.reviewSubtask = async () => {
      reviewCalls += 1;
      return reviewCalls === 1 ? needsRepair : approved;
    };
    internal.executeSubtask = async (...rawArgs: unknown[]) => {
      repairCalls += 1;
      const [args] = rawArgs as [{
        dependencyPatchPaths: string[];
      }];
      assert.deepEqual(args.dependencyPatchPaths, ["F:/deps/base.patch"]);

      return {
        ...initialResult,
        workerReport: {
          ...initialWorkerReport,
          summary: "Tightened the engine core public API after manager review."
        },
        repairAttempts: 1,
        status: "completed"
      };
    };

    const reviewed = await internal.reviewAndRepairSubtask({
      input: buildTaskInput(tempRoot),
      runtimeOptions: {},
      managerThread: { id: "manager-thread" },
      taskSpec,
      result: initialResult,
      repoPath: tempRoot,
      baseCommit: "base-commit",
      outputDir: runDir,
      subtasksDir,
      worktreesRoot,
      stateStore,
      dependencyPatchPaths: ["F:/deps/base.patch"]
    });

    assert.equal(reviewed.reviewVerdict.status, "approved");
    assert.equal(reviewed.repairAttempts, 1);
    assert.equal(reviewCalls, 2);
    assert.equal(repairCalls, 1);
    assert.equal(stateStore.snapshot().subtasks[subTask.id]?.status, "approved");
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

test("runLocalVerificationWithDependencies applies approved dependency patches before local tests", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "codex-dependency-verify-"));

  try {
    const repoPath = path.join(tempRoot, "repo");
    const worktreesRoot = path.join(tempRoot, "worktrees");
    await ensureDir(repoPath);
    await ensureDir(path.join(repoPath, "src"));
    await ensureDir(path.join(repoPath, "test"));
    await ensureDir(worktreesRoot);

    await fs.writeFile(
      path.join(repoPath, "package.json"),
      JSON.stringify({ name: "dependency-fixture", private: true, type: "module" }, null, 2),
      "utf8"
    );
    await fs.writeFile(
      path.join(repoPath, "src", "math.js"),
      [
        "export function add(left, right) {",
        "  throw new Error('not implemented');",
        "}",
        ""
      ].join("\n"),
      "utf8"
    );
    await fs.writeFile(
      path.join(repoPath, "src", "scene.js"),
      [
        "export function computeScore() {",
        "  throw new Error('not implemented');",
        "}",
        ""
      ].join("\n"),
      "utf8"
    );
    await fs.writeFile(
      path.join(repoPath, "test", "scene.test.js"),
      [
        "import test from 'node:test';",
        "import assert from 'node:assert/strict';",
        "import { computeScore } from '../src/scene.js';",
        "",
        "test('computeScore uses the shared math helper', () => {",
        "  assert.equal(computeScore(), 3);",
        "});",
        ""
      ].join("\n"),
      "utf8"
    );

    assert.equal((await runGit(repoPath, ["init"])).exitCode, 0);
    assert.equal((await runGit(repoPath, ["add", "."])).exitCode, 0);
    assert.equal(
      (
        await runGit(repoPath, [
          "-c",
          "user.name=Codex",
          "-c",
          "user.email=codex@example.com",
          "commit",
          "-m",
          "fixture"
        ])
      ).exitCode,
      0
    );

    const baseCommit = await resolveBaseCommit(repoPath);

    const dependencyWorktree = path.join(worktreesRoot, "math-helper");
    const dependencyPatchPath = path.join(tempRoot, "math-helper.patch");
    await createDetachedWorktree(repoPath, dependencyWorktree, baseCommit);
    await fs.writeFile(
      path.join(dependencyWorktree, "src", "math.js"),
      [
        "export function add(left, right) {",
        "  return left + right;",
        "}",
        ""
      ].join("\n"),
      "utf8"
    );
    await collectPatch(dependencyWorktree, dependencyPatchPath);

    const currentWorktree = path.join(worktreesRoot, "scene-score");
    const currentPatchPath = path.join(tempRoot, "scene-score.patch");
    await createDetachedWorktree(repoPath, currentWorktree, baseCommit);
    await fs.writeFile(
      path.join(currentWorktree, "src", "scene.js"),
      [
        "import { add } from './math.js';",
        "",
        "export function computeScore() {",
        "  return add(1, 2);",
        "}",
        ""
      ].join("\n"),
      "utf8"
    );
    await collectPatch(currentWorktree, currentPatchPath);

    const orchestrator = new MultiCodexOrchestrator();
    const internal = orchestrator as unknown as {
      runLocalVerificationWithDependencies(args: {
        repoPath: string;
        baseCommit: string;
        worktreePath: string;
        worktreesRoot: string;
        subTaskId: string;
        commands: string[];
        patchPath: string;
        patchIsEmpty: boolean;
        dependencyPatchPaths: string[];
      }): Promise<{ status: string; commands: Array<{ command: string }> }>;
    };

    const currentMathSource = await fs.readFile(path.join(currentWorktree, "src", "math.js"), "utf8");
    const withDependencies = await internal.runLocalVerificationWithDependencies({
      repoPath,
      baseCommit,
      worktreePath: currentWorktree,
      worktreesRoot,
      subTaskId: "scene-score",
      commands: ["node --test test/scene.test.js"],
      patchPath: currentPatchPath,
      patchIsEmpty: false,
      dependencyPatchPaths: [dependencyPatchPath]
    });

    assert.match(currentMathSource, /not implemented/);
    assert.equal(withDependencies.status, "passed");
    assert.ok(
      withDependencies.commands.some((commandResult) => commandResult.command.includes("math-helper.patch"))
    );
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});
