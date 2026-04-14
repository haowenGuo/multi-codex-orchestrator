import fs from "node:fs/promises";
import path from "node:path";
import { MultiCodexOrchestrator } from "./orchestrator.js";
import type { TaskInput } from "./types.js";

function getArg(name: string) {
  const inline = process.argv.find((arg) => arg.startsWith(`${name}=`));
  if (inline) {
    return inline.slice(name.length + 1);
  }

  const index = process.argv.indexOf(name);
  if (index === -1) {
    return undefined;
  }
  return process.argv[index + 1];
}

async function looksLikeResumeTarget(target: string) {
  const resolved = path.resolve(target);

  if (path.basename(resolved).toLowerCase() === "run-state.json") {
    return true;
  }

  try {
    const stats = await fs.stat(resolved);
    return stats.isDirectory();
  } catch {
    return false;
  }
}

async function main() {
  const orchestrator = new MultiCodexOrchestrator();
  const positionalArg = process.argv.slice(2).find((arg) => !arg.startsWith("--"));
  const configPath = getArg("--task") ?? positionalArg;
  const resumeTarget = getArg("--resume") ?? (configPath && (await looksLikeResumeTarget(configPath)) ? configPath : undefined);

  const summary = resumeTarget
    ? await orchestrator.resume(path.resolve(resumeTarget))
    : await (async () => {
        if (!configPath) {
          throw new Error(
            "Usage: npm run dev -- <task.json> | --task <task.json> | --resume <run-dir-or-run-state.json>"
          );
        }

        const resolvedConfigPath = path.resolve(configPath);
        const raw = await fs.readFile(resolvedConfigPath, "utf8");
        const input = JSON.parse(raw) as TaskInput;
        return orchestrator.run(input);
      })();

  console.log(`runId: ${summary.runId}`);
  console.log(`outputDir: ${summary.outputDir}`);
  console.log(`baseCommit: ${summary.baseCommit}`);
  console.log(`finalStatus: ${summary.finalVerdict.status}`);
  console.log(summary.finalVerdict.summary);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
