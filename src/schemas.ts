export const taskSpecSchema = {
  type: "object",
  properties: {
    taskSummary: { type: "string" },
    repoContext: {
      type: "object",
      properties: {
        summary: { type: "string" },
        keyModules: { type: "array", items: { type: "string" } },
        architectureNotes: { type: "array", items: { type: "string" } },
        risks: { type: "array", items: { type: "string" } }
      },
      required: ["summary", "keyModules", "architectureNotes", "risks"],
      additionalProperties: false
    },
    subTasks: {
      type: "array",
      minItems: 1,
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          title: { type: "string" },
          objective: { type: "string" },
          moduleBoundary: { type: "string" },
          fileScope: { type: "array", items: { type: "string" } },
          contextFiles: { type: "array", items: { type: "string" } },
          localVerificationCommands: { type: "array", items: { type: "string" } },
          acceptanceCriteria: { type: "array", items: { type: "string" } },
          dependencies: { type: "array", items: { type: "string" } }
        },
        required: [
          "id",
          "title",
          "objective",
          "moduleBoundary",
          "fileScope",
          "contextFiles",
          "localVerificationCommands",
          "acceptanceCriteria",
          "dependencies"
        ],
        additionalProperties: false
      }
    },
    integrationOrder: { type: "array", items: { type: "string" } },
    managerNotes: { type: "array", items: { type: "string" } }
  },
  required: ["taskSummary", "repoContext", "subTasks", "integrationOrder", "managerNotes"],
  additionalProperties: false
} as const;

export const workerReportSchema = {
  type: "object",
  properties: {
    status: { type: "string", enum: ["completed", "partial", "blocked"] },
    summary: { type: "string" },
    changedFiles: { type: "array", items: { type: "string" } },
    testsRun: { type: "array", items: { type: "string" } },
    risks: { type: "array", items: { type: "string" } },
    followUp: { type: "array", items: { type: "string" } }
  },
  required: ["status", "summary", "changedFiles", "testsRun", "risks", "followUp"],
  additionalProperties: false
} as const;

export const reviewVerdictSchema = {
  type: "object",
  properties: {
    status: { type: "string", enum: ["approved", "needs_repair", "rejected"] },
    reason: { type: "string" },
    scopeCompliance: { type: "boolean" },
    concerns: { type: "array", items: { type: "string" } },
    nextActions: { type: "array", items: { type: "string" } }
  },
  required: ["status", "reason", "scopeCompliance", "concerns", "nextActions"],
  additionalProperties: false
} as const;

export const blockedEscalationSchema = {
  type: "object",
  properties: {
    action: { type: "string", enum: ["retry_with_guidance", "reject_subtask"] },
    reason: { type: "string" },
    updatedObjective: { type: "string" },
    additionalContextFiles: { type: "array", items: { type: "string" } },
    additionalAcceptanceCriteria: { type: "array", items: { type: "string" } },
    additionalLocalVerificationCommands: { type: "array", items: { type: "string" } },
    managerNotes: { type: "array", items: { type: "string" } }
  },
  required: [
    "action",
    "reason",
    "additionalContextFiles",
    "additionalAcceptanceCriteria",
    "additionalLocalVerificationCommands",
    "managerNotes"
  ],
  additionalProperties: false
} as const;

export const conflictResolutionSchema = {
  type: "object",
  properties: {
    status: { type: "string", enum: ["resolved", "blocked", "failed"] },
    summary: { type: "string" },
    changedFiles: { type: "array", items: { type: "string" } },
    risks: { type: "array", items: { type: "string" } },
    followUp: { type: "array", items: { type: "string" } }
  },
  required: ["status", "summary", "changedFiles", "risks", "followUp"],
  additionalProperties: false
} as const;

export const finalVerdictSchema = {
  type: "object",
  properties: {
    status: { type: "string", enum: ["accepted", "needs_follow_up", "failed"] },
    summary: { type: "string" },
    acceptedSubtaskIds: { type: "array", items: { type: "string" } },
    remainingRisks: { type: "array", items: { type: "string" } },
    nextActions: { type: "array", items: { type: "string" } }
  },
  required: ["status", "summary", "acceptedSubtaskIds", "remainingRisks", "nextActions"],
  additionalProperties: false
} as const;
