import fs from "node:fs/promises";
import type { Dirent } from "node:fs";
import path from "node:path";
import type { CCAgentTool, CCToolOptions } from "../types.js";
import { errorResult, textResult } from "../types.js";

const MAX_RESULTS = 500;

const PARAMETERS = {
  type: "object",
  properties: {
    pattern: {
      type: "string",
      description:
        'Glob pattern to match file paths. Examples: "**/*.ts", "src/**/*.test.ts", "*.json". Use ** for recursive matching.',
    },
    search_path: {
      type: "string",
      description:
        "Root directory to search in. Defaults to the workspace root. Can be an absolute or workspace-relative path.",
    },
  },
  required: ["pattern"],
  additionalProperties: false,
} as const;

type Params = {
  pattern?: unknown;
  search_path?: unknown;
};

/**
 * Native Node.js recursive glob using fs.glob (Node 22+) or a fallback
 * recursive readdir walk for older Node.js versions.
 */
async function globFiles(rootDir: string, pattern: string): Promise<string[]> {
  const results: string[] = [];

  // Convert glob pattern to a regex for matching relative paths
  const regexStr = pattern
    .replace(/\./g, "\\.")
    .replace(/\*\*/g, "§DOUBLE§")
    .replace(/\*/g, "[^/]*")
    .replace(/§DOUBLE§/g, ".*")
    .replace(/\?/g, "[^/]");
  const regex = new RegExp(`^${regexStr}$`);

  async function walk(dir: string): Promise<void> {
    let entries: Dirent[];
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      // Skip hidden dirs and common noise dirs
      if (
        entry.name.startsWith(".") ||
        entry.name === "node_modules" ||
        entry.name === "dist" ||
        entry.name === "__pycache__"
      ) {
        continue;
      }
      const fullPath = path.join(dir, entry.name);
      const relPath = path.relative(rootDir, fullPath).replace(/\\/g, "/");
      if (entry.isDirectory()) {
        if (results.length < MAX_RESULTS) {
          await walk(fullPath);
        }
      } else if (regex.test(relPath) || regex.test(entry.name)) {
        results.push(fullPath);
        if (results.length >= MAX_RESULTS) {
          return;
        }
      }
    }
  }

  await walk(rootDir);
  return results;
}

export function createGlobTool(opts: CCToolOptions): CCAgentTool {
  return {
    name: "cc_glob",
    label: "Glob Search",
    displaySummary: "Find files by glob pattern",
    description: `Find files in the workspace by glob pattern. Use this to locate source files before reading or editing them.

Examples:
- "**/*.ts" – all TypeScript files
- "src/**/*.test.ts" – all TypeScript tests under src/
- "*.json" – JSON files in the workspace root

Always skips: node_modules/, dist/, __pycache__/, hidden directories (.*).
Returns at most ${MAX_RESULTS} results.`,
    parameters: PARAMETERS as unknown as Record<string, unknown>,

    execute: async (_toolCallId, rawParams) => {
      const params = rawParams as Params;

      const rawPattern =
        typeof params.pattern === "string" ? params.pattern.trim() : undefined;
      if (!rawPattern) {
        return errorResult("pattern is required.");
      }

      const rawSearchPath =
        typeof params.search_path === "string" ? params.search_path.trim() : undefined;

      let searchRoot: string;
      if (rawSearchPath) {
        searchRoot = path.isAbsolute(rawSearchPath)
          ? rawSearchPath
          : path.resolve(opts.workspaceDir, rawSearchPath);
      } else {
        searchRoot = opts.workspaceDir;
      }

      let files: string[];
      try {
        files = await globFiles(searchRoot, rawPattern);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        return errorResult(`Glob search failed: ${msg}`);
      }

      if (files.length === 0) {
        return textResult(
          `No files matched "${rawPattern}" under "${searchRoot}".`,
          { pattern: rawPattern, search_path: searchRoot, count: 0 },
        );
      }

      const truncated = files.length >= MAX_RESULTS;
      const listed = files
        .map((f) => path.relative(searchRoot, f).replace(/\\/g, "/"))
        .join("\n");
      const note = truncated
        ? `\n[Results capped at ${MAX_RESULTS}. Narrow your pattern or search_path.]`
        : "";

      return textResult(
        `Found ${files.length} file${files.length !== 1 ? "s" : ""} matching "${rawPattern}":\n${listed}${note}`,
        { pattern: rawPattern, search_path: searchRoot, count: files.length, truncated },
      );
    },
  };
}
