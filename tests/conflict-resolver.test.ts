import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  writeConflictReport,
  writeConflictResolutionReport,
  writeTestReport,
  writeWorkerArtifacts
} from "../src/artifacts.js";
import { ensureDir, pathExists } from "../src/fs-utils.js";
import { collectPatch, createDetachedWorktree, listChangedFiles, resolveBaseCommit } from "../src/git.js";
import { MultiCodexOrchestrator } from "../src/orchestrator.js";
import { runShellCommand } from "../src/process-utils.js";
import { RunStateStore } from "../src/state-store.js";
import type {
  ConflictResolutionReport,
  ReviewedSubTaskResult,
  ReviewVerdict,
  SubTaskSpec,
  TaskInput,
  TaskSpec,
  TestReport,
  WorkerReport
} from "../src/types.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const workspaceRoot = path.resolve(__dirname, "..", "..");
const fixtureRepo = path.join(workspaceRoot, "examples", "conflict-target-repo");

async function createApprovedSubtaskFixture(args: {
  repoPath: string;
  baseCommit: string;
  worktreesRoot: string;
  subtasksDir: string;
  id: string;
  title: string;
  objective: string;
  acceptanceCriteria: string[];
  localVerificationCommand: string;
  summary: string;
  transformSource: (source: string) => string;
}): Promise<ReviewedSubTaskResult> {
  const subTask: SubTaskSpec = {
    id: args.id,
    title: args.title,
    objective: args.objective,
    moduleBoundary: "report formatter",
    fileScope: ["src/report.js"],
    contextFiles: ["src/report.js", `test/${args.id === "add-prefix-label" ? "prefix" : "total"}.test.js`],
    localVerificationCommands: [args.localVerificationCommand],
    acceptanceCriteria: args.acceptanceCriteria,
    dependencies: []
  };

  const subtaskDir = path.join(args.subtasksDir, args.id);
  const worktreePath = path.join(args.worktreesRoot, args.id);
  await ensureDir(subtaskDir);
  await createDetachedWorktree(args.repoPath, worktreePath, args.baseCommit);

  const sourceFile = path.join(worktreePath, "src", "report.js");
  const updatedSource = args.transformSource(await fs.readFile(sourceFile, "utf8"));
  await fs.writeFile(sourceFile, updatedSource, "utf8");

  const patchPath = path.join(subtaskDir, "patch.diff");
  const patchText = await collectPatch(worktreePath, patchPath);
  const changedFiles = await listChangedFiles(worktreePath);

  const commandResult = await runShellCommand(args.localVerificationCommand, worktreePath);
  assert.equal(commandResult.exitCode, 0, `${args.id} local verification should pass`);

  const testReport: TestReport = {
    scope: "local",
    status: "passed",
    commands: [commandResult]
  };
  await writeTestReport(subtaskDir, "test-report.json", testReport);

  const workerReport: WorkerReport = {
    status: "completed",
    summary: args.summary,
    changedFiles,
    testsRun: [args.localVerificationCommand],
    risks: [],
    followUp: []
  };
  await writeWorkerArtifacts(subtaskDir, workerReport, { fixture: true, subTaskId: args.id });

  const reviewVerdict: ReviewVerdict = {
    status: "approved",
    reason: "Fixture subtask approved for conflict resolver regression.",
    scopeCompliance: true,
    concerns: [],
    nextActions: []
  };

  return {
    subTask,
    subtaskDir,
    worktreePath,
    workerReport,
    patchBundle: {
      changedFiles,
      patchPath,
      isEmpty: patchText.trim().length === 0
    },
    testReport,
    repairAttempts: 0,
    status: "completed",
    reviewVerdict
  };
}

test("integrateAndTest resolves overlapping approved patches through the conflict resolver path", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "codex-conflict-regression-"));

  try {
    const repoPath = path.join(tempRoot, "repo");
    const runDir = path.join(tempRoot, "run");
    const integrationDir = path.join(runDir, "integration");
    const subtasksDir = path.join(runDir, "subtasks");
    const worktreesRoot = path.join(runDir, "worktrees");

    await fs.cp(fixtureRepo, repoPath, { recursive: true });
    await ensureDir(integrationDir);
    await ensureDir(subtasksDir);
    await ensureDir(worktreesRoot);

    const baseCommit = await resolveBaseCommit(repoPath);

    const prefixSubtask = await createApprovedSubtaskFixture({
      repoPath,
      baseCommit,
      worktreesRoot,
      subtasksDir,
      id: "add-prefix-label",
      title: "Add the Test Summary label",
      objective: "Change the report prefix to 'Test Summary' without changing the total-count behavior.",
      acceptanceCriteria: ["formatReport starts with 'Test Summary:'."],
      localVerificationCommand: "node --test test/prefix.test.js",
      summary: "Updated the report label to use 'Test Summary'.",
      transformSource: (source) => source.replace("Summary:", "Test Summary:")
    });

    const totalSubtask = await createApprovedSubtaskFixture({
      repoPath,
      baseCommit,
      worktreesRoot,
      subtasksDir,
      id: "add-total-count",
      title: "Add the total count",
      objective: "Append the total count to the report string without changing the existing label.",
      acceptanceCriteria: ["formatReport includes '(4 total)' for passed=3 and failed=1."],
      localVerificationCommand: "node --test test/total.test.js",
      summary: "Appended the total count to the report formatter output.",
      transformSource: (source) =>
        source.replace("failed`;", "failed (${passed + failed} total)`;")
    });

    const taskInput: TaskInput = {
      repoPath,
      goal: "Resolve a deterministic integration conflict between two approved report-formatting patches.",
      acceptanceCriteria: [
        "The final report string is 'Test Summary: 3 passed, 1 failed (4 total)'.",
        "The conflict resolver is invoked exactly once.",
        "The global repository tests pass after conflict resolution."
      ],
      constraints: [
        "Use the overlapping approved patches from the fixture subtasks.",
        "Resolve the conflict inside the integration worktree.",
        "Do not rerun worker generation during this regression test."
      ],
      globalTestCommands: ["npm test"],
      maxWorkers: 2,
      maxRepairAttempts: 0,
      maxBlockedEscalations: 0,
      maxConflictResolutionAttempts: 1
    };

    const taskSpec: TaskSpec = {
      taskSummary: "Conflict resolver regression fixture",
      repoContext: {
        summary: "Two independently approved changes both edit the same return line in src/report.js.",
        keyModules: ["src/report.js"],
        architectureNotes: ["Local tests validate the prefix and total count separately.", "Global tests require both changes together."],
        risks: ["Patches overlap on the same line and must be merged during integration."]
      },
      subTasks: [prefixSubtask.subTask, totalSubtask.subTask],
      integrationOrder: [prefixSubtask.subTask.id, totalSubtask.subTask.id],
      managerNotes: ["This fixture intentionally produces an apply conflict in integration."]
    };

    const stateStore = RunStateStore.create({
      runId: "conflict-resolver-regression",
      goal: taskInput.goal,
      repoPath,
      outputDir: runDir
    });
    await stateStore.init();

    const orchestrator = new MultiCodexOrchestrator();
    let resolverCalls = 0;
    const internal = orchestrator as unknown as {
      integrateAndTest(args: {
        input: TaskInput;
        runtimeOptions: object;
        repoPath: string;
        baseCommit: string;
        outputDir: string;
        integrationDir: string;
        worktreesRoot: string;
        taskSpec: TaskSpec;
        approved: ReviewedSubTaskResult[];
        stateStore: RunStateStore;
      }): Promise<TestReport>;
      resolvePatchConflict(args: {
        integrationDir: string;
        integrationWorktree: string;
        failedResult: ReviewedSubTaskResult;
        alreadyApplied: ReviewedSubTaskResult[];
        remaining: ReviewedSubTaskResult[];
        applyError: string;
        stateStore: RunStateStore;
      }): Promise<ConflictResolutionReport>;
    };

    internal.resolvePatchConflict = async ({
      integrationDir,
      integrationWorktree,
      failedResult,
      alreadyApplied,
      remaining,
      applyError,
      stateStore
    }) => {
      resolverCalls += 1;

      await writeConflictReport(integrationDir, {
        failedSubTaskId: failedResult.subTask.id,
        failedPatchPath: failedResult.patchBundle.patchPath,
        applyError,
        alreadyAppliedSubTaskIds: alreadyApplied.map((item) => item.subTask.id),
        remainingSubTaskIds: remaining.map((item) => item.subTask.id)
      });

      const sourceFile = path.join(integrationWorktree, "src", "report.js");
      const existing = await fs.readFile(sourceFile, "utf8");
      const next = existing.replace(
        "  return `Test Summary: ${passed} passed, ${failed} failed`;",
        "  return `Test Summary: ${passed} passed, ${failed} failed (${passed + failed} total)`;"
      );

      assert.notEqual(next, existing, "resolver should see the prefix-only version before merging the total count");
      await fs.writeFile(sourceFile, next, "utf8");

      const report: ConflictResolutionReport = {
        status: "resolved",
        summary: "Merged the prefix-label patch with the total-count patch inside src/report.js.",
        changedFiles: ["src/report.js"],
        risks: [],
        followUp: []
      };

      await writeConflictResolutionReport(integrationDir, report, { fixture: true, resolverCalls });
      await stateStore.recordIntegrationConflict(
        path.join(integrationDir, "conflict-report.json"),
        path.join(integrationDir, "conflict-resolution-report.json")
      );

      return report;
    };

    const globalReport = await internal.integrateAndTest({
      input: taskInput,
      runtimeOptions: {},
      repoPath,
      baseCommit,
      outputDir: runDir,
      integrationDir,
      worktreesRoot,
      taskSpec,
      approved: [prefixSubtask, totalSubtask],
      stateStore
    });

    assert.equal(globalReport.status, "passed");
    assert.equal(resolverCalls, 1);
    assert.ok(await pathExists(path.join(integrationDir, "conflict-report.json")));
    assert.ok(await pathExists(path.join(integrationDir, "conflict-resolution-report.json")));

    const conflictReport = JSON.parse(
      await fs.readFile(path.join(integrationDir, "conflict-report.json"), "utf8")
    ) as { failedSubTaskId: string };
    assert.equal(conflictReport.failedSubTaskId, "add-total-count");

    const integratedSource = await fs.readFile(
      path.join(worktreesRoot, "_integration", "src", "report.js"),
      "utf8"
    );
    assert.match(integratedSource, /Test Summary: \$\{passed\} passed, \$\{failed\} failed \(\$\{passed \+ failed\} total\)/);

    const snapshot = stateStore.snapshot();
    assert.equal(snapshot.integrationConflictReportPath, path.join(integrationDir, "conflict-report.json"));
    assert.equal(
      snapshot.integrationConflictResolutionPath,
      path.join(integrationDir, "conflict-resolution-report.json")
    );
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});
