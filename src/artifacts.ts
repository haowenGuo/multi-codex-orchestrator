import path from "node:path";
import { markdownList, writeJson, writeText } from "./fs-utils.js";
import type {
  BlockedEscalationPlan,
  BlockedReport,
  ConflictResolutionReport,
  FailureReport,
  PatchConflictReport,
  ReviewVerdict,
  SubTaskSpec,
  TaskInput,
  TaskSpec,
  TestReport,
  WorkerReport
} from "./types.js";

export async function writeTaskInput(runDir: string, input: TaskInput) {
  await writeJson(path.join(runDir, "task-input.json"), input);
}

export async function writeTaskSpec(runDir: string, spec: TaskSpec) {
  await writeJson(path.join(runDir, "task-spec.json"), spec);
  const repoContext = [
    "# Repo Context",
    "",
    spec.repoContext.summary,
    "",
    "## Key Modules",
    markdownList(spec.repoContext.keyModules),
    "",
    "## Architecture Notes",
    markdownList(spec.repoContext.architectureNotes),
    "",
    "## Risks",
    markdownList(spec.repoContext.risks)
  ].join("\n");

  await writeText(path.join(runDir, "repo-context.md"), `${repoContext}\n`);
}

export async function writeWorkOrder(
  subtaskDir: string,
  subtask: SubTaskSpec,
  taskSpec: TaskSpec,
  repoPath: string,
  options?: { managerNotes?: string[] }
) {
  const managerNotes = options?.managerNotes ?? taskSpec.managerNotes;
  await writeJson(path.join(subtaskDir, "work-order.json"), {
    repoPath,
    subtask,
    sharedRepoContext: taskSpec.repoContext,
    managerNotes
  });

  const md = [
    `# Work Order ${subtask.id}`,
    "",
    `## Title`,
    subtask.title,
    "",
    `## Objective`,
    subtask.objective,
    "",
    `## Module Boundary`,
    subtask.moduleBoundary,
    "",
    `## File Scope`,
    markdownList(subtask.fileScope),
    "",
    `## Context Files`,
    markdownList(subtask.contextFiles),
    "",
    `## Acceptance Criteria`,
    markdownList(subtask.acceptanceCriteria),
    "",
    `## Local Verification Commands`,
    markdownList(subtask.localVerificationCommands),
    "",
    `## Dependencies`,
    markdownList(subtask.dependencies),
    "",
    `## Shared Repo Context`,
    taskSpec.repoContext.summary,
    "",
    `## Manager Notes`,
    markdownList(managerNotes)
  ].join("\n");

  await writeText(path.join(subtaskDir, "work-order.md"), `${md}\n`);
}

export async function writeWorkerArtifacts(subtaskDir: string, report: WorkerReport, turn: unknown) {
  await writeJson(path.join(subtaskDir, "worker-report.json"), report);
  await writeJson(path.join(subtaskDir, "worker-turn.json"), turn);
}

export async function writeFailureReport(subtaskDir: string, report: FailureReport) {
  await writeJson(path.join(subtaskDir, "failure-report.json"), report);
  const md = [
    `# Failure Report ${report.subTaskId}`,
    "",
    `## Failed Command`,
    `\`${report.failedCommand}\``,
    "",
    `## Hypothesis`,
    report.hypothesis,
    "",
    `## Related Files`,
    markdownList(report.relatedFiles),
    "",
    `## Stdout`,
    "```text",
    report.stdout.trim(),
    "```",
    "",
    `## Stderr`,
    "```text",
    report.stderr.trim(),
    "```"
  ].join("\n");
  await writeText(path.join(subtaskDir, "failure-report.md"), `${md}\n`);
}

export async function writeBlockedReport(subtaskDir: string, report: BlockedReport) {
  await writeJson(path.join(subtaskDir, "blocked-report.json"), report);
  const md = [
    `# Blocked Report ${report.subTaskId}`,
    "",
    `## Worker Status`,
    report.workerReport.status,
    "",
    `## Summary`,
    report.workerReport.summary,
    "",
    `## Changed Files`,
    markdownList(report.changedFiles),
    "",
    `## Risks`,
    markdownList(report.workerReport.risks),
    "",
    `## Follow Up`,
    markdownList(report.workerReport.followUp),
    "",
    `## Patch Bundle`,
    report.patchPath,
    "",
    `## Local Verification`,
    report.testReport.status
  ].join("\n");

  await writeText(path.join(subtaskDir, "blocked-report.md"), `${md}\n`);
}

export async function writeEscalationPlan(subtaskDir: string, plan: BlockedEscalationPlan) {
  await writeJson(path.join(subtaskDir, "escalation-plan.json"), plan);
  const md = [
    `# Escalation Plan`,
    "",
    `## Action`,
    plan.action,
    "",
    `## Reason`,
    plan.reason,
    "",
    `## Updated Objective`,
    plan.updatedObjective ?? "(unchanged)",
    "",
    `## Additional Context Files`,
    markdownList(plan.additionalContextFiles),
    "",
    `## Additional Acceptance Criteria`,
    markdownList(plan.additionalAcceptanceCriteria),
    "",
    `## Additional Local Verification Commands`,
    markdownList(plan.additionalLocalVerificationCommands),
    "",
    `## Manager Notes`,
    markdownList(plan.managerNotes)
  ].join("\n");

  await writeText(path.join(subtaskDir, "escalation-plan.md"), `${md}\n`);
}

export async function writeTestReport(targetDir: string, fileName: string, report: TestReport) {
  await writeJson(path.join(targetDir, fileName), report);
}

export async function writeReviewVerdict(subtaskDir: string, verdict: ReviewVerdict) {
  await writeJson(path.join(subtaskDir, "review-verdict.json"), verdict);
  const md = [
    `# Review Verdict`,
    "",
    `## Status`,
    verdict.status,
    "",
    `## Reason`,
    verdict.reason,
    "",
    `## Scope Compliance`,
    verdict.scopeCompliance ? "true" : "false",
    "",
    `## Concerns`,
    markdownList(verdict.concerns),
    "",
    `## Next Actions`,
    markdownList(verdict.nextActions)
  ].join("\n");

  await writeText(path.join(subtaskDir, "review-verdict.md"), `${md}\n`);
}

export async function writeConflictReport(targetDir: string, report: PatchConflictReport) {
  await writeJson(path.join(targetDir, "conflict-report.json"), report);
  const md = [
    `# Patch Conflict Report`,
    "",
    `## Failed Subtask`,
    report.failedSubTaskId,
    "",
    `## Failed Patch`,
    report.failedPatchPath,
    "",
    `## Already Applied`,
    markdownList(report.alreadyAppliedSubTaskIds),
    "",
    `## Remaining`,
    markdownList(report.remainingSubTaskIds),
    "",
    `## Apply Error`,
    "```text",
    report.applyError.trim(),
    "```"
  ].join("\n");

  await writeText(path.join(targetDir, "conflict-report.md"), `${md}\n`);
}

export async function writeConflictResolutionReport(targetDir: string, report: ConflictResolutionReport, turn: unknown) {
  await writeJson(path.join(targetDir, "conflict-resolution-report.json"), report);
  await writeJson(path.join(targetDir, "conflict-resolution-turn.json"), turn);
}
