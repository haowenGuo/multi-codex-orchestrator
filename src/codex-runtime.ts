import { Codex, type Thread, type ThreadEvent, type ThreadItem, type ThreadOptions, type Usage } from "@openai/codex-sdk";

export interface RuntimeOptions {
  model?: string;
  apiKey?: string;
  baseUrl?: string;
  managerReasoningEffort?: "minimal" | "low" | "medium" | "high" | "xhigh";
  workerReasoningEffort?: "minimal" | "low" | "medium" | "high" | "xhigh";
}

export interface RunJsonCallbacks {
  onThreadStarted?: (threadId: string) => void | Promise<void>;
}

export interface BufferedTurn {
  items: ThreadItem[];
  finalResponse: string;
  usage: Usage | null;
}

export function createCodexClient(options: RuntimeOptions) {
  return new Codex({
    ...(options.apiKey ? { apiKey: options.apiKey } : {}),
    ...(options.baseUrl ? { baseUrl: options.baseUrl } : {})
  });
}

function threadOptions(
  base: RuntimeOptions,
  overrides: ThreadOptions
): ThreadOptions {
  return {
    model: base.model,
    approvalPolicy: "never",
    ...overrides
  };
}

export function createManagerThread(
  options: RuntimeOptions,
  workingDirectory: string,
  additionalDirectories: string[]
) {
  const codex = createCodexClient(options);
  return codex.startThread(
    threadOptions(options, {
      workingDirectory,
      additionalDirectories,
      sandboxMode: "read-only",
      modelReasoningEffort: options.managerReasoningEffort ?? "high"
    })
  );
}

export function createWorkerThread(
  options: RuntimeOptions,
  workingDirectory: string,
  additionalDirectories: string[]
) {
  const codex = createCodexClient(options);
  return codex.startThread(
    threadOptions(options, {
      workingDirectory,
      additionalDirectories,
      sandboxMode: "workspace-write",
      modelReasoningEffort: options.workerReasoningEffort ?? "medium"
    })
  );
}

export function resumeManagerThread(
  options: RuntimeOptions,
  threadId: string,
  workingDirectory: string,
  additionalDirectories: string[]
) {
  const codex = createCodexClient(options);
  return codex.resumeThread(
    threadId,
    threadOptions(options, {
      workingDirectory,
      additionalDirectories,
      sandboxMode: "read-only",
      modelReasoningEffort: options.managerReasoningEffort ?? "high"
    })
  );
}

export function resumeWorkerThread(
  options: RuntimeOptions,
  threadId: string,
  workingDirectory: string,
  additionalDirectories: string[]
) {
  const codex = createCodexClient(options);
  return codex.resumeThread(
    threadId,
    threadOptions(options, {
      workingDirectory,
      additionalDirectories,
      sandboxMode: "workspace-write",
      modelReasoningEffort: options.workerReasoningEffort ?? "medium"
    })
  );
}

export async function runJson<T>(
  thread: Thread,
  prompt: string,
  schema: unknown,
  callbacks: RunJsonCallbacks = {}
) {
  const streamed = await thread.runStreamed(prompt, { outputSchema: schema });
  const items: ThreadItem[] = [];
  let finalResponse = "";
  let usage: Usage | null = null;

  for await (const event of streamed.events) {
    await handleEvent(event, callbacks);

    if (event.type === "item.completed") {
      items.push(event.item);
      if (event.item.type === "agent_message") {
        finalResponse = event.item.text;
      }
    } else if (event.type === "turn.completed") {
      usage = event.usage;
    } else if (event.type === "turn.failed") {
      throw new Error(event.error.message);
    } else if (event.type === "error") {
      throw new Error(event.message);
    }
  }

  const turn: BufferedTurn = { items, finalResponse, usage };
  return {
    data: JSON.parse(finalResponse) as T,
    turn
  };
}

async function handleEvent(event: ThreadEvent, callbacks: RunJsonCallbacks) {
  if (event.type === "thread.started" && callbacks.onThreadStarted) {
    await callbacks.onThreadStarted(event.thread_id);
  }
}
