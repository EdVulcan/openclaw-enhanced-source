import fs from "node:fs/promises";
import path from "node:path";
import type { CCFileBridge, CCToolOptions } from "./types.js";

function getFileBridge(opts: CCToolOptions): CCFileBridge | undefined {
  return opts.fileBridge ?? opts.sandboxFsBridge;
}

export function resolveWorkspacePath(filePath: string, workspaceDir: string): string {
  const workspaceRoot = path.resolve(workspaceDir);
  const absolutePath = path.isAbsolute(filePath)
    ? path.resolve(filePath)
    : path.resolve(workspaceRoot, filePath);
  const relativePath = path.relative(workspaceRoot, absolutePath);

  if (relativePath.startsWith("..") || path.isAbsolute(relativePath)) {
    throw new Error(
      `Path escapes the workspace root: ${absolutePath} is outside ${workspaceRoot}.`,
    );
  }

  return absolutePath;
}

export async function readWorkspaceTextFile(
  opts: CCToolOptions,
  absolutePath: string,
  signal?: AbortSignal,
): Promise<string> {
  const bridge = getFileBridge(opts);
  if (bridge) {
    return (await bridge.readFile(absolutePath, signal)).toString("utf-8");
  }
  return await fs.readFile(absolutePath, "utf-8");
}

export async function ensureWorkspaceDirectory(
  opts: CCToolOptions,
  absoluteDirPath: string,
  signal?: AbortSignal,
): Promise<void> {
  const bridge = getFileBridge(opts);
  if (bridge?.mkdirp) {
    await bridge.mkdirp(absoluteDirPath, signal);
    return;
  }
  await fs.mkdir(absoluteDirPath, { recursive: true });
}

export async function writeWorkspaceTextFile(
  opts: CCToolOptions,
  absolutePath: string,
  content: string,
  signal?: AbortSignal,
): Promise<void> {
  const bridge = getFileBridge(opts);
  if (bridge) {
    await bridge.writeFile(absolutePath, content, signal);
    return;
  }
  await fs.mkdir(path.dirname(absolutePath), { recursive: true });
  await fs.writeFile(absolutePath, content, "utf-8");
}
