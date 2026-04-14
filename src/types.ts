export interface TaskInput {
  repoPath: string;
  goal: string;
  acceptanceCriteria: string[];
  constraints: string[];
  globalTestCommands: string[];
  baseRef?: string;
  maxWorkers?: number;
  maxRepairAttempts?: number;
  maxBlockedEscalations?: number;
  maxConflictResolutionAttempts?: number;
  outputRoot?: string;
  model?: string;
  managerReasoningEffort?: "minimal" | "low" | "medium" | "high" | "xhigh";
  workerReasoningEffort?: "minimal" | "low" | "medium" | "high" | "xhigh";
}

export interface RepoContext {
  summary: string;
  keyModules: string[];
  architectureNotes: string[];
  risks: string[];
}

export interface SubTaskSpec {
  id: string;
  title: string;
  objective: string;
  moduleBoundary: string;
  fileScope: string[];
  contextFiles: string[];
  localVerificationCommands: string[];
  acceptanceCriteria: string[];
  dependencies: string[];
}

export interface TaskSpec {
  taskSummary: string;
  repoContext: RepoContext;
  subTasks: SubTaskSpec[];
  integrationOrder: string[];
  managerNotes: string[];
}

export interface WorkerReport {
  status: "completed" | "partial" | "blocked";
  summary: string;
  changedFiles: string[];
  testsRun: string[];
  risks: string[];
  followUp: string[];
}

export interface PatchBundle {
  changedFiles: string[];
  patchPath: string;
  isEmpty: boolean;
}

export interface CommandResult {
  command: string;
  cwd: string;
  exitCode: number;
  stdout: string;
  stderr: string;
  durationMs: number;
}

export interface TestReport {
  scope: "local" | "global";
  status: "passed" | "failed" | "skipped";
  commands: CommandResult[];
}

export interface ReviewVerdict {
  status: "approved" | "needs_repair" | "rejected";
  reason: string;
  scopeCompliance: boolean;
  concerns: string[];
  nextActions: string[];
}

export type RepairContext =
  | "verification_failure"
  | "manager_review";

export interface FailureReport {
  subTaskId: string;
  failedCommand: string;
  stdout: string;
  stderr: string;
  relatedFiles: string[];
  hypothesis: string;
}

export interface BlockedReport {
  subTaskId: string;
  workerReport: WorkerReport;
  changedFiles: string[];
  patchPath: string;
  testReport: TestReport;
}

export interface BlockedEscalationPlan {
  action: "retry_with_guidance" | "reject_subtask";
  reason: string;
  updatedObjective?: string;
  additionalContextFiles: string[];
  additionalAcceptanceCriteria: string[];
  additionalLocalVerificationCommands: string[];
  managerNotes: string[];
}

export interface PatchConflictReport {
  failedSubTaskId: string;
  failedPatchPath: string;
  applyError: string;
  alreadyAppliedSubTaskIds: string[];
  remainingSubTaskIds: string[];
}

export interface ConflictResolutionReport {
  status: "resolved" | "blocked" | "failed";
  summary: string;
  changedFiles: string[];
  risks: string[];
  followUp: string[];
}

export interface SubTaskExecutionResult {
  subTask: SubTaskSpec;
  subtaskDir: string;
  worktreePath: string;
  workerReport: WorkerReport;
  patchBundle: PatchBundle;
  testReport: TestReport;
  repairAttempts: number;
  status: "completed" | "failed";
}

export interface ReviewedSubTaskResult extends SubTaskExecutionResult {
  reviewVerdict: ReviewVerdict;
}

export interface FinalVerdict {
  status: "accepted" | "needs_follow_up" | "failed";
  summary: string;
  acceptedSubtaskIds: string[];
  remainingRisks: string[];
  nextActions: string[];
}

export interface RunSummary {
  runId: string;
  repoPath: string;
  baseCommit: string;
  outputDir: string;
  taskSpec: TaskSpec;
  subtasks: ReviewedSubTaskResult[];
  globalTestReport: TestReport;
  finalVerdict: FinalVerdict;
}

export type RunLifecycleStatus =
  | "created"
  | "planning"
  | "executing"
  | "reviewing"
  | "integrating"
  | "completed"
  | "failed";

export type WorktreeLeaseStatus =
  | "provisioning"
  | "active"
  | "released"
  | "failed";

export type SubTaskLifecycleStatus =
  | "queued"
  | "running"
  | "blocked"
  | "repairing"
  | "reviewing"
  | "approved"
  | "rejected"
  | "failed";

export interface WorktreeLease {
  leaseId: string;
  ownerId: string;
  role: "worker" | "integration";
  worktreePath: string;
  baseCommit: string;
  status: WorktreeLeaseStatus;
  acquiredAt: string;
  releasedAt?: string;
  cleanupPolicy: "retain" | "remove";
  notes?: string;
}

export interface SubTaskRunState {
  subTaskId: string;
  title?: string;
  status: SubTaskLifecycleStatus;
  workerThreadId?: string;
  repairThreadIds: string[];
  repairContext?: RepairContext;
  fileScope: string[];
  worktreeLease?: WorktreeLease;
  workerReportPath?: string;
  blockedReportPath?: string;
  escalationPlanPath?: string;
  failureReportPath?: string;
  patchPath?: string;
  changedFiles: string[];
  testReportPath?: string;
  reviewVerdictPath?: string;
  repairAttempts: number;
  blockedEscalationAttempts: number;
  lastError?: string;
  updatedAt: string;
}

export interface RunState {
  runId: string;
  status: RunLifecycleStatus;
  goal: string;
  repoPath: string;
  outputDir: string;
  baseCommit?: string;
  managerThreadId?: string;
  integrationThreadId?: string;
  taskSpecPath?: string;
  taskInputPath?: string;
  globalTestReportPath?: string;
  finalVerdictPath?: string;
  integrationConflictReportPath?: string;
  integrationConflictResolutionPath?: string;
  managerTurnPaths: string[];
  leases: WorktreeLease[];
  subtasks: Record<string, SubTaskRunState>;
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
  lastError?: string;
}
