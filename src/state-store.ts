import path from "node:path";
import { readJson, writeJson } from "./fs-utils.js";
import type { RepairContext, RunState, SubTaskRunState } from "./types.js";

type Mutator = (state: RunState) => RunState | void;

function nowIso() {
  return new Date().toISOString();
}

export class RunStateStore {
  private readonly statePath: string;
  private state: RunState;
  private writeChain: Promise<void>;

  constructor(initialState: RunState, statePath?: string) {
    this.state = initialState;
    this.statePath = statePath ?? path.join(initialState.outputDir, "run-state.json");
    this.writeChain = Promise.resolve();
  }

  static async load(statePath: string) {
    const state = await readJson<RunState>(statePath);
    return new RunStateStore(state, statePath);
  }

  static create(params: {
    runId: string;
    goal: string;
    repoPath: string;
    outputDir: string;
  }) {
    const timestamp = nowIso();
    return new RunStateStore({
      runId: params.runId,
      status: "created",
      goal: params.goal,
      repoPath: params.repoPath,
      outputDir: params.outputDir,
      managerTurnPaths: [],
      leases: [],
      subtasks: {},
      createdAt: timestamp,
      updatedAt: timestamp
    });
  }

  snapshot() {
    return structuredClone(this.state);
  }

  async init() {
    await this.flush();
  }

  async update(mutator: Mutator) {
    this.writeChain = this.writeChain.then(async () => {
      const maybeNext = mutator(this.state);
      const nextState = maybeNext ? maybeNext : this.state;
      nextState.updatedAt = nowIso();
      this.state = nextState;
      await writeJson(this.statePath, this.state);
    });

    await this.writeChain;
  }

  async flush() {
    await writeJson(this.statePath, this.state);
  }

  private ensureSubtask(subTaskId: string) {
    if (!this.state.subtasks[subTaskId]) {
      this.state.subtasks[subTaskId] = {
        subTaskId,
        status: "queued",
        repairThreadIds: [],
        fileScope: [],
        changedFiles: [],
        repairAttempts: 0,
        blockedEscalationAttempts: 0,
        updatedAt: nowIso()
      } satisfies SubTaskRunState;
    }
    return this.state.subtasks[subTaskId];
  }

  async markPlanning(baseCommit: string, taskInputPath: string) {
    await this.update((state) => {
      state.status = "planning";
      state.baseCommit = baseCommit;
      state.taskInputPath = taskInputPath;
    });
  }

  async recordManagerThread(threadId: string | null | undefined, turnPath?: string, taskSpecPath?: string) {
    await this.update((state) => {
      if (threadId) {
        state.managerThreadId = threadId;
      }
      if (turnPath && !state.managerTurnPaths.includes(turnPath)) {
        state.managerTurnPaths.push(turnPath);
      }
      if (taskSpecPath) {
        state.taskSpecPath = taskSpecPath;
      }
    });
  }

  async registerSubtask(subtask: { id: string; title: string; fileScope: string[] }) {
    await this.update((state) => {
      const existing = this.ensureSubtask(subtask.id);
      existing.title = subtask.title;
      existing.fileScope = [...subtask.fileScope];
      existing.updatedAt = nowIso();
    });
  }

  async activateLease(lease: RunState["leases"][number]) {
    await this.update((state) => {
      const existing = state.leases.find((item) => item.leaseId === lease.leaseId);
      if (existing) {
        Object.assign(existing, lease, { status: lease.status, acquiredAt: lease.acquiredAt });
      } else {
        state.leases.push({ ...lease });
      }

      if (lease.role === "worker") {
        const subtask = this.ensureSubtask(lease.ownerId);
        subtask.worktreeLease = { ...lease };
        subtask.updatedAt = nowIso();
      }
    });
  }

  async releaseLease(leaseId: string, notes?: string) {
    await this.update((state) => {
      const lease = state.leases.find((item) => item.leaseId === leaseId);
      if (!lease) {
        return;
      }

      lease.status = "released";
      lease.releasedAt = nowIso();
      if (notes) {
        lease.notes = notes;
      }

      if (lease.role === "worker") {
        const subtask = this.ensureSubtask(lease.ownerId);
        if (subtask.worktreeLease) {
          subtask.worktreeLease.status = "released";
          subtask.worktreeLease.releasedAt = lease.releasedAt;
          subtask.worktreeLease.notes = lease.notes;
        }
        subtask.updatedAt = nowIso();
      }
    });
  }

  async markSubtaskRunning(params: {
    subTaskId: string;
    title: string;
    fileScope: string[];
    workerThreadId?: string | null;
  }) {
    await this.update((state) => {
      state.status = "executing";
      const subtask = this.ensureSubtask(params.subTaskId);
      subtask.title = params.title;
      subtask.fileScope = [...params.fileScope];
      subtask.status = "running";
      if (params.workerThreadId) {
        subtask.workerThreadId = params.workerThreadId;
      }
      subtask.updatedAt = nowIso();
    });
  }

  async markBlocked(subTaskId: string, blockedReportPath: string, error?: string) {
    await this.update((state) => {
      state.status = "executing";
      const subtask = this.ensureSubtask(subTaskId);
      subtask.status = "blocked";
      subtask.blockedReportPath = blockedReportPath;
      if (error) {
        subtask.lastError = error;
      }
      subtask.updatedAt = nowIso();
    });
  }

  async markRepairing(
    subTaskId: string,
    params: {
      repairThreadId?: string | null;
      lastError?: string;
      repairAttempts?: number;
      repairContext?: RepairContext;
    } = {}
  ) {
    await this.update((state) => {
      const subtask = this.ensureSubtask(subTaskId);
      subtask.status = "repairing";
      if (params.repairThreadId && !subtask.repairThreadIds.includes(params.repairThreadId)) {
        subtask.repairThreadIds.push(params.repairThreadId);
      }
      if (params.lastError) {
        subtask.lastError = params.lastError;
      }
      if (params.repairAttempts !== undefined) {
        subtask.repairAttempts = params.repairAttempts;
      }
      if (params.repairContext) {
        subtask.repairContext = params.repairContext;
      }
      subtask.updatedAt = nowIso();
    });
  }

  async recordSubtaskArtifacts(params: {
    subTaskId: string;
    workerReportPath: string;
    patchPath: string;
    changedFiles: string[];
    testReportPath: string;
    repairAttempts: number;
    workerThreadId?: string | null;
  }) {
    await this.update((state) => {
      const subtask = this.ensureSubtask(params.subTaskId);
      if (params.workerThreadId) {
        subtask.workerThreadId = params.workerThreadId;
      }
      subtask.workerReportPath = params.workerReportPath;
      subtask.patchPath = params.patchPath;
      subtask.changedFiles = [...params.changedFiles];
      subtask.testReportPath = params.testReportPath;
      subtask.repairAttempts = params.repairAttempts;
      subtask.updatedAt = nowIso();
    });
  }

  async recordEscalationPlan(subTaskId: string, escalationPlanPath: string, blockedEscalationAttempts: number) {
    await this.update((state) => {
      const subtask = this.ensureSubtask(subTaskId);
      subtask.escalationPlanPath = escalationPlanPath;
      subtask.blockedEscalationAttempts = blockedEscalationAttempts;
      subtask.updatedAt = nowIso();
    });
  }

  async markReviewing(subTaskId: string) {
    await this.update((state) => {
      state.status = "reviewing";
      const subtask = this.ensureSubtask(subTaskId);
      subtask.status = "reviewing";
      subtask.updatedAt = nowIso();
    });
  }

  async recordReviewVerdict(subTaskId: string, verdictPath: string) {
    await this.update((state) => {
      const subtask = this.ensureSubtask(subTaskId);
      subtask.reviewVerdictPath = verdictPath;
      subtask.updatedAt = nowIso();
    });
  }

  async recordReviewOutcome(subTaskId: string, verdictPath: string, status: "approved" | "rejected") {
    await this.update((state) => {
      const subtask = this.ensureSubtask(subTaskId);
      subtask.reviewVerdictPath = verdictPath;
      subtask.status = status;
      subtask.repairContext = undefined;
      subtask.updatedAt = nowIso();
    });
  }

  async recordFailureReport(subTaskId: string, failureReportPath: string, error?: string) {
    await this.update((state) => {
      const subtask = this.ensureSubtask(subTaskId);
      subtask.failureReportPath = failureReportPath;
      if (error) {
        subtask.lastError = error;
      }
      subtask.updatedAt = nowIso();
    });
  }

  async markSubtaskFailed(subTaskId: string, error: string) {
    await this.update((state) => {
      const subtask = this.ensureSubtask(subTaskId);
      subtask.status = "failed";
      subtask.lastError = error;
      subtask.updatedAt = nowIso();
    });
  }

  async markIntegrating(lease: RunState["leases"][number]) {
    await this.update((state) => {
      state.status = "integrating";
      const existing = state.leases.find((item) => item.leaseId === lease.leaseId);
      if (existing) {
        Object.assign(existing, lease);
      } else {
        state.leases.push({ ...lease });
      }
    });
  }

  async recordIntegrationThread(threadId: string | null | undefined) {
    await this.update((state) => {
      if (threadId) {
        state.integrationThreadId = threadId;
      }
    });
  }

  async recordIntegrationConflict(conflictReportPath?: string, conflictResolutionReportPath?: string) {
    await this.update((state) => {
      state.integrationConflictReportPath = conflictReportPath;
      state.integrationConflictResolutionPath = conflictResolutionReportPath;
    });
  }

  async recordGlobalResult(globalTestReportPath: string) {
    await this.update((state) => {
      state.globalTestReportPath = globalTestReportPath;
    });
  }

  async complete(finalVerdictPath: string) {
    await this.update((state) => {
      state.status = "completed";
      state.finalVerdictPath = finalVerdictPath;
      state.completedAt = nowIso();
    });
  }

  async fail(error: string) {
    await this.update((state) => {
      state.status = "failed";
      state.lastError = error;
      state.completedAt = nowIso();
    });
  }
}
