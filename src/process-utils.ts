import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import type { CommandResult } from "./types.js";

const execFileAsync = promisify(execFile);

export async function runGit(cwd: string, args: string[]) {
  const start = Date.now();
  try {
    const { stdout, stderr } = await execFileAsync("git", ["-C", cwd, ...args], {
      encoding: "utf8",
      maxBuffer: 8 * 1024 * 1024
    });
    return {
      command: `git -C ${cwd} ${args.join(" ")}`,
      cwd,
      exitCode: 0,
      stdout,
      stderr,
      durationMs: Date.now() - start
    } satisfies CommandResult;
  } catch (error) {
    const typed = error as { stdout?: string; stderr?: string; code?: number };
    return {
      command: `git -C ${cwd} ${args.join(" ")}`,
      cwd,
      exitCode: typed.code ?? 1,
      stdout: typed.stdout ?? "",
      stderr: typed.stderr ?? String(error),
      durationMs: Date.now() - start
    } satisfies CommandResult;
  }
}

export async function runShellCommand(command: string, cwd: string): Promise<CommandResult> {
  const start = Date.now();

  return new Promise<CommandResult>((resolve) => {
    const child = spawn(command, {
      cwd,
      shell: true,
      stdio: ["ignore", "pipe", "pipe"]
    });

    let stdout = "";
    let stderr = "";

    child.stdout?.on("data", (chunk) => {
      stdout += String(chunk);
    });

    child.stderr?.on("data", (chunk) => {
      stderr += String(chunk);
    });

    child.on("close", (code) => {
      resolve({
        command,
        cwd,
        exitCode: code ?? 1,
        stdout,
        stderr,
        durationMs: Date.now() - start
      });
    });
  });
}
