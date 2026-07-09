import {
  readWorkspaceTextFile,
  resolveWorkspacePath,
  writeWorkspaceTextFile,
} from "../fs-bridge.js";
import type { CCAgentTool, CCToolOptions } from "../types.js";
import { errorResult, textResult } from "../types.js";

const PARAMETERS = {
  type: "object",
  properties: {
    file_path: {
      type: "string",
      description:
        "Absolute path to the file to edit. Relative paths are resolved against the workspace root.",
    },
    old_string: {
      type: "string",
      description:
        "The EXACT text to find and replace. Must appear EXACTLY ONCE in the file (including whitespace and indentation). The search is literal, not a regex. If this string is not uniquely found, the tool returns an error instead of silently corrupting the file.",
    },
    new_string: {
      type: "string",
      description:
        "The text to replace old_string with. Leave empty to delete old_string. Preserve indentation and language conventions.",
    },
  },
  required: ["file_path", "old_string", "new_string"],
  additionalProperties: false,
} as const;

type Params = {
  file_path?: unknown;
  old_string?: unknown;
  new_string?: unknown;
};

/**
 * Count all non-overlapping occurrences of `needle` in `haystack`.
 * Uses indexOf loop for correctness on arbitrary text (no regex escaping needed).
 */
function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  let count = 0;
  let pos = 0;
  while ((pos = haystack.indexOf(needle, pos)) !== -1) {
    count++;
    pos += needle.length;
  }
  return count;
}

/**
 * Generate a minimal unified-diff-style context snippet for display.
 * Shows up to 3 lines before and after the changed region.
 */
function buildDiffSnippet(original: string, modified: string, filePath: string): string {
  const origLines = original.split("\n");
  const modLines = modified.split("\n");

  let firstDiff = 0;
  while (
    firstDiff < origLines.length &&
    firstDiff < modLines.length &&
    origLines[firstDiff] === modLines[firstDiff]
  ) {
    firstDiff++;
  }

  const contextBefore = Math.max(0, firstDiff - 3);
  const snippet = [
    `--- ${filePath} (original)`,
    `+++ ${filePath} (modified)`,
    `@@ -${firstDiff + 1} @@`,
  ];

  for (let i = contextBefore; i < Math.min(firstDiff, origLines.length); i++) {
    snippet.push(` ${origLines[i]}`);
  }
  for (let i = firstDiff; i < Math.min(firstDiff + 20, origLines.length); i++) {
    snippet.push(`-${origLines[i]}`);
  }
  for (let i = firstDiff; i < Math.min(firstDiff + 20, modLines.length); i++) {
    snippet.push(`+${modLines[i]}`);
  }
  return snippet.join("\n");
}

export function createFileEditTool(opts: CCToolOptions): CCAgentTool {
  return {
    name: "cc_edit",
    label: "Edit File",
    displaySummary: "Precisely replace an exact string in a file (surgical edit)",
    description: `Make a precise, surgical edit to an existing file by replacing an exact string with a new string.

CRITICAL RULES:
1. old_string MUST appear EXACTLY ONCE in the file. If it appears 0 or 2+ times, the tool returns an error; expand old_string to make it unique.
2. old_string must be an exact character match including all whitespace and indentation.
3. Prefer this tool over cc_write (full overwrite) for any file that already exists.
4. To insert new content, include a unique surrounding context in old_string.
5. To delete content, set new_string to "".
6. After editing, consider running the project's test/lint command to verify correctness.`,
    parameters: PARAMETERS as unknown as Record<string, unknown>,

    execute: async (_toolCallId, rawParams, signal) => {
      const params = rawParams as Params;
      const rawPath =
        typeof params.file_path === "string" ? params.file_path.trim() : undefined;
      if (!rawPath) {
        return errorResult("file_path is required.");
      }

      const oldString = typeof params.old_string === "string" ? params.old_string : undefined;
      if (oldString === undefined) {
        return errorResult("old_string is required.");
      }

      const newString = typeof params.new_string === "string" ? params.new_string : "";
      if (oldString === newString) {
        return errorResult("old_string and new_string are identical; no change would be made.");
      }

      let absPath: string;
      try {
        absPath = resolveWorkspacePath(rawPath, opts.workspaceDir);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        return errorResult(msg);
      }

      let content: string;
      try {
        content = await readWorkspaceTextFile(opts, absPath, signal);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        return errorResult(`Cannot read "${absPath}": ${msg}`);
      }

      const occurrences = countOccurrences(content, oldString);
      if (occurrences === 0) {
        const hint = content
          .split("\n")
          .map((line, i) => ({ line, i }))
          .filter(({ line }) =>
            oldString
              .split("\n")[0]
              .trim()
              .split(/\s+/)
              .some((word) => word.length > 4 && line.includes(word)),
          )
          .slice(0, 5)
          .map(({ line, i }) => `  L${i + 1}: ${line.trim()}`)
          .join("\n");

        return errorResult(
          `old_string not found in "${absPath}".\n` +
            `Tip: Use cc_read to view the file and copy the exact text you want to replace.\n` +
            (hint ? `Possible nearby lines:\n${hint}` : ""),
        );
      }

      if (occurrences > 1) {
        return errorResult(
          `old_string appears ${occurrences} times in "${absPath}", but must appear exactly once.\n` +
            "Expand old_string to include more surrounding context to make the target unique.",
        );
      }

      const modified = content.replace(oldString, newString);
      const diffSnippet = buildDiffSnippet(content, modified, absPath);

      try {
        await writeWorkspaceTextFile(opts, absPath, modified, signal);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        return errorResult(`Cannot write "${absPath}": ${msg}`);
      }

      const origLineCount = content.split("\n").length;
      const newLineCount = modified.split("\n").length;
      const lineDelta = newLineCount - origLineCount;
      const lineDeltaStr =
        lineDelta === 0
          ? "no line count change"
          : lineDelta > 0
            ? `+${lineDelta} lines`
            : `${lineDelta} lines`;

      return textResult(
        `Successfully edited "${absPath}" (${lineDeltaStr}).\n\n${diffSnippet}`,
        {
          file_path: absPath,
          original_lines: origLineCount,
          new_lines: newLineCount,
          line_delta: lineDelta,
        },
      );
    },
  };
}
