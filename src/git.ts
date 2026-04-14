import fs from "node:fs/promises";
import path from "node:path";
import { ensureDir, writeText } from "./fs-utils.js";
import { runGit } from "./process-utils.js";

export async function ensureGitRepo(repoPath: string) {
  const result = await runGit(repoPath, ["rev-parse", "--is-inside-work-tree"]);
  if (result.exitCode !== 0 || !result.stdout.trim().includes("true")) {
    throw new Error(`Not a git repository: ${repoPath}`);
  }
}

export async function resolveBaseCommit(repoPath: string, baseRef?: string) {
  const result = await runGit(repoPath, ["rev-parse", baseRef ?? "HEAD"]);
  if (result.exitCode !== 0) {
    throw new Error(`Failed to resolve base ref ${baseRef ?? "HEAD"}: ${result.stderr}`);
  }
  return result.stdout.trim();
}

export async function createDetachedWorktree(repoPath: string, worktreePath: string, baseCommit: string) {
  await fs.rm(worktreePath, { recursive: true, force: true });
  await ensureDir(path.dirname(worktreePath));
  const result = await runGit(repoPath, ["worktree", "add", "--detach", "--force", worktreePath, baseCommit]);
  if (result.exitCode !== 0) {
    throw new Error(`Failed to create worktree at ${worktreePath}: ${result.stderr}`);
  }
}

export async function collectPatch(worktreePath: string, patchPath: string) {
  const diff = await runGit(worktreePath, ["diff", "--binary", "--no-ext-diff"]);
  if (diff.exitCode !== 0) {
    throw new Error(`Failed to collect patch: ${diff.stderr}`);
  }
  await writeText(patchPath, diff.stdout);
  return diff.stdout;
}

export async function listChangedFiles(worktreePath: string) {
  const diff = await runGit(worktreePath, ["diff", "--name-only", "--relative"]);
  if (diff.exitCode !== 0) {
    throw new Error(`Failed to list changed files: ${diff.stderr}`);
  }
  return diff.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

export async function tryApplyPatch(worktreePath: string, patchPath: string) {
  return runGit(worktreePath, ["apply", "--3way", "--whitespace=nowarn", patchPath]);
}

export async function applyPatch(worktreePath: string, patchPath: string) {
  const result = await tryApplyPatch(worktreePath, patchPath);
  if (result.exitCode !== 0) {
    throw new Error(`Failed to apply patch ${patchPath}: ${result.stderr}`);
  }
}

export async function removeWorktree(repoPath: string, worktreePath: string) {
  const result = await runGit(repoPath, ["worktree", "remove", "--force", worktreePath]);
  if (result.exitCode !== 0) {
    await fs.rm(worktreePath, { recursive: true, force: true });
  }
}
