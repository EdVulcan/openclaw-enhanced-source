import { readWorkspaceTextFile, resolveWorkspacePath } from "../fs-bridge.js";
import type { CCAgentTool, CCToolOptions } from "../types.js";
import { errorResult, textResult } from "../types.js";

/** Maximum lines to return in a single call (prevents context-window flooding). */
const MAX_LINES = 2000;

/** TypeBox-compatible JSON Schema for the tool parameters. */
const PARAMETERS = {
  type: "object",
  properties: {
    file_path: {
      type: "string",
      description:
        "Absolute path to the file to read. Relative paths are resolved against the workspace root.",
    },
    start_line: {
      type: "number",
      description: "1-indexed first line to read (inclusive). Omit to start from line 1.",
    },
    end_line: {
      type: "number",
      description: `1-indexed last line to read (inclusive). Omit to read to end of file. Max ${MAX_LINES} lines per call.`,
    },
  },
  required: ["file_path"],
  additionalProperties: false,
} as const;

type Params = {
  file_path?: unknown;
  start_line?: unknown;
  end_line?: unknown;
};

export function createFileReadTool(opts: CCToolOptions): CCAgentTool {
  return {
    name: "cc_read",
    label: "Read File",
    displaySummary: "Read file contents (optionally by line range)",
    description: `Read the full or partial content of a file.
Supports line-range selection to avoid flooding the context window.
Always prefer reading specific line ranges when you know approximately where the relevant code lives.
Returns the content with 1-indexed line numbers prefixed to each line.`,
    parameters: PARAMETERS as unknown as Record<string, unknown>,

    execute: async (_toolCallId, rawParams, signal) => {
      const params = rawParams as Params;
      const rawPath =
        typeof params.file_path === "string" ? params.file_path.trim() : undefined;
      if (!rawPath) {
        return errorResult("file_path is required and must be a non-empty string.");
      }

      let absPath: string;
      try {
        absPath = resolveWorkspacePath(rawPath, opts.workspaceDir);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        return errorResult(msg);
      }

      const startLine =
        typeof params.start_line === "number" && params.start_line > 0
          ? Math.floor(params.start_line)
          : 1;
      const endLine =
        typeof params.end_line === "number" && params.end_line >= startLine
          ? Math.floor(params.end_line)
          : undefined;

      let content: string;
      try {
        content = await readWorkspaceTextFile(opts, absPath, signal);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        return errorResult(`Cannot read "${absPath}": ${msg}`);
      }

      const allLines = content.split("\n");
      const totalLines = allLines.length;

      const from = Math.max(1, startLine);
      const to = endLine ? Math.min(endLine, totalLines) : totalLines;
      const cappedTo = Math.min(to, from + MAX_LINES - 1);

      const selectedLines = allLines.slice(from - 1, cappedTo);
      const numbered = selectedLines
        .map((line, idx) => `${String(from + idx).padStart(6, " ")} | ${line}`)
        .join("\n");

      const truncatedNote =
        cappedTo < to
          ? `\n[Truncated at ${MAX_LINES} lines. Call again with start_line=${cappedTo + 1} to continue.]`
          : "";

      const header = `File: ${absPath} (${totalLines} total lines, showing ${from}-${cappedTo})\n`;

      return textResult(header + numbered + truncatedNote, {
        file_path: absPath,
        start_line: from,
        end_line: cappedTo,
        total_lines: totalLines,
      });
    },
  };
}
