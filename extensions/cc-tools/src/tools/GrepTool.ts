import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import type { Dirent } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type { CCAgentTool, CCToolOptions } from "../types.js";
import { errorResult, textResult } from "../types.js";

const execFileAsync = promisify(execFile);
const MAX_RESULTS = 200;
const MAX_LINE_LEN = 300;

const PARAMETERS = {
  type: "object",
  properties: {
    pattern: {
      type: "string",
      description:
        "The text pattern to search for. Interpreted as a regular expression unless include_literal is true.",
    },
    search_path: {
      type: "string",
      description:
        "Directory or file to search in. Defaults to the workspace root. Relative paths are resolved against workspace root.",
    },
    include: {
      type: "string",
      description:
        'Comma-separated glob patterns to restrict which files are searched. E.g. "*.ts,*.tsx" or "*.py".',
    },
    case_sensitive: {
      type: "boolean",
      description: "Whether the search is case-sensitive. Default: false.",
    },
    literal: {
      type: "boolean",
      description:
        "Treat pattern as a fixed literal string, not a regex. Default: false.",
    },
  },
  required: ["pattern"],
  additionalProperties: false,
} as const;

type Params = {
  pattern?: unknown;
  search_path?: unknown;
  include?: unknown;
  case_sensitive?: unknown;
  literal?: unknown;
};

/** Try ripgrep first, fall back to Node.js manual search. */
async function tryRipgrep(
  pattern: string,
  searchPath: string,
  include: string[],
  caseSensitive: boolean,
  literal: boolean,
): Promise<{ lines: string[]; usedRg: boolean }> {
  const args = [
    "--line-number",
    "--no-heading",
    "--color=never",
    `--max-count=${MAX_RESULTS}`,
  ];

  if (!caseSensitive) args.push("--ignore-case");
  if (literal) args.push("--fixed-strings");
  for (const inc of include) {
    args.push("--glob", inc.trim());
  }
  args.push("--", pattern, searchPath);

  try {
    const { stdout } = await execFileAsync("rg", args, {
      maxBuffer: 4 * 1024 * 1024,
      timeout: 15_000,
    });
    return {
      lines: stdout.split("\n").filter(Boolean),
      usedRg: true,
    };
  } catch {
    // rg not available or no matches (exit 1 = no matches in ripgrep)
    return { lines: [], usedRg: false };
  }
}

/** Manual Node.js grep fallback */
async function nodeGrep(
  pattern: string,
  searchPath: string,
  include: string[],
  caseSensitive: boolean,
  literal: boolean,
): Promise<string[]> {
  const flags = caseSensitive ? "" : "i";
  const regex = literal
    ? new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), flags)
    : new RegExp(pattern, flags);

  const results: string[] = [];

  async function searchFile(filePath: string): Promise<void> {
    if (results.length >= MAX_RESULTS) return;
    let text: string;
    try {
      text = await fs.readFile(filePath, "utf-8");
    } catch {
      return;
    }
    const lines = text.split("\n");
    for (let i = 0; i < lines.length; i++) {
      if (regex.test(lines[i])) {
        const truncated =
          lines[i].length > MAX_LINE_LEN
            ? lines[i].slice(0, MAX_LINE_LEN) + "…"
            : lines[i];
        results.push(`${filePath}:${i + 1}:${truncated}`);
        if (results.length >= MAX_RESULTS) return;
      }
    }
  }

  // Include filter → simple extension matching
  const extFilters =
    include.length > 0
      ? include.flatMap((g) => {
          const m = g.trim().match(/\*\.(\w+)$/);
          return m ? [`.${m[1]}`] : [];
        })
      : [];

  async function walk(dir: string): Promise<void> {
    if (results.length >= MAX_RESULTS) return;
    let entries: Dirent[];
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (
        entry.name.startsWith(".") ||
        entry.name === "node_modules" ||
        entry.name === "dist" ||
        entry.name === "__pycache__"
      ) {
        continue;
      }
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (
        extFilters.length === 0 ||
        extFilters.some((ext) => entry.name.endsWith(ext))
      ) {
        await searchFile(full);
      }
    }
  }

  const stat = await fs.stat(searchPath).catch(() => null);
  if (stat?.isFile()) {
    await searchFile(searchPath);
  } else {
    await walk(searchPath);
  }

  return results;
}

export function createGrepTool(opts: CCToolOptions): CCAgentTool {
  return {
    name: "cc_grep",
    label: "Grep Search",
    displaySummary: "Search file contents by pattern or regex",
    description: `Search file contents for a pattern across the codebase.
Uses ripgrep (rg) when available for blazing speed; falls back to a Node.js implementation.
Returns file paths and line numbers so you can target cc_read for context.

Returns at most ${MAX_RESULTS} matches. Narrow pattern or use include to reduce noise.`,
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
      let searchPath: string;
      if (rawSearchPath) {
        searchPath = path.isAbsolute(rawSearchPath)
          ? rawSearchPath
          : path.resolve(opts.workspaceDir, rawSearchPath);
      } else {
        searchPath = opts.workspaceDir;
      }

      const rawInclude =
        typeof params.include === "string" ? params.include : undefined;
      const includes = rawInclude ? rawInclude.split(",").filter(Boolean) : [];
      const caseSensitive = params.case_sensitive === true;
      const literal = params.literal === true;

      // Try ripgrep first
      const { lines: rgLines, usedRg } = await tryRipgrep(
        rawPattern,
        searchPath,
        includes,
        caseSensitive,
        literal,
      );

      let matchLines: string[];
      let engine: string;

      if (usedRg && rgLines.length > 0) {
        matchLines = rgLines;
        engine = "ripgrep";
      } else if (!usedRg) {
        // rg not found — use Node.js fallback
        matchLines = await nodeGrep(rawPattern, searchPath, includes, caseSensitive, literal);
        engine = "node-fallback";
      } else {
        // rg ran but returned no matches
        matchLines = [];
        engine = "ripgrep";
      }

      if (matchLines.length === 0) {
        return textResult(
          `No matches for "${rawPattern}" in "${searchPath}"${includes.length ? ` (filter: ${includes.join(",")})` : ""}.`,
          { pattern: rawPattern, count: 0, engine },
        );
      }

      const truncated = matchLines.length >= MAX_RESULTS;
      const body = matchLines.join("\n");
      const note = truncated
        ? `\n[Results capped at ${MAX_RESULTS}. Narrow your pattern, search_path, or use include filter.]`
        : "";

      return textResult(
        `${matchLines.length} match${matchLines.length !== 1 ? "es" : ""} for "${rawPattern}" [${engine}]:\n${body}${note}`,
        { pattern: rawPattern, count: matchLines.length, engine, truncated },
      );
    },
  };
}
