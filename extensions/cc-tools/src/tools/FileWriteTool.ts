import { resolveWorkspacePath, writeWorkspaceTextFile } from "../fs-bridge.js";
import type { CCAgentTool, CCToolOptions } from "../types.js";
import { errorResult, textResult } from "../types.js";

const PARAMETERS = {
  type: "object",
  properties: {
    file_path: {
      type: "string",
      description:
        "Absolute path for the new file. Relative paths are resolved against the workspace root. Parent directories are created automatically.",
    },
    content: {
      type: "string",
      description:
        "The complete new file content. This OVERWRITES any existing file. Prefer cc_edit for targeted edits to existing files.",
    },
  },
  required: ["file_path", "content"],
  additionalProperties: false,
} as const;

type Params = {
  file_path?: unknown;
  content?: unknown;
};

export function createFileWriteTool(opts: CCToolOptions): CCAgentTool {
  return {
    name: "cc_write",
    label: "Write File",
    displaySummary: "Create or overwrite a file with given content",
    description: `Create a new file or fully overwrite an existing file.

WARNING: This replaces the entire file content.
- For NEW files: use this tool freely.
- For EXISTING files: strongly prefer cc_edit (surgical replacement) unless you intend to rewrite the entire file.
- Parent directories are created automatically if they do not exist.`,
    parameters: PARAMETERS as unknown as Record<string, unknown>,

    execute: async (_toolCallId, rawParams, signal) => {
      const params = rawParams as Params;
      const rawPath =
        typeof params.file_path === "string" ? params.file_path.trim() : undefined;
      if (!rawPath) {
        return errorResult("file_path is required.");
      }
      const content = typeof params.content === "string" ? params.content : undefined;
      if (content === undefined) {
        return errorResult("content is required.");
      }

      let absPath: string;
      try {
        absPath = resolveWorkspacePath(rawPath, opts.workspaceDir);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        return errorResult(msg);
      }

      try {
        await writeWorkspaceTextFile(opts, absPath, content, signal);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        return errorResult(`Cannot write "${absPath}": ${msg}`);
      }

      const lineCount = content.split("\n").length;
      return textResult(
        `Successfully wrote ${lineCount} line${lineCount !== 1 ? "s" : ""} to "${absPath}".`,
        { file_path: absPath, line_count: lineCount },
      );
    },
  };
}
