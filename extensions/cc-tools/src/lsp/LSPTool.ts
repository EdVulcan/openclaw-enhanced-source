import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import type { CCAgentTool, CCToolOptions } from "../types.js";
import { errorResult, textResult } from "../types.js";
import { lspManager, type SupportedLanguage } from "./lsp-manager.js";

const execFileAsync = promisify(execFile);

const PARAMETERS = {
  type: "object",
  properties: {
    action: {
      type: "string",
      enum: ["definition", "references", "hover", "check"],
      description: [
        '"definition" – find where a symbol is defined (jump-to-definition)',
        '"references" – find all usages of a symbol across the codebase',
        '"hover"      – get type signature and documentation for a symbol',
        '"check"      – check whether typescript-language-server is installed (no other params needed)',
      ].join("\n"),
    },
    file_path: {
      type: "string",
      description:
        "Absolute path to the file containing the symbol. Required for definition/references/hover.",
    },
    line: {
      type: "number",
      description: "1-indexed line number of the symbol in the file.",
    },
    character: {
      type: "number",
      description:
        "0-indexed character offset within the line (column). Place it inside the symbol name.",
    },
    language: {
      type: "string",
      enum: ["typescript", "javascript", "python"],
      description: "Language of the file. Defaults to typescript.",
    },
  },
  required: ["action"],
  additionalProperties: false,
} as const;

type LspAction = "definition" | "references" | "hover" | "check";

type Params = {
  action?: unknown;
  file_path?: unknown;
  line?: unknown;
  character?: unknown;
  language?: unknown;
};

/** Convert file path to file:// URI */
function toUri(filePath: string): string {
  const normalized = filePath.replace(/\\/g, "/");
  return normalized.startsWith("/")
    ? `file://${normalized}`
    : `file:///${normalized}`;
}

/** Format a Location or LocationLink result from LSP */
function formatLocation(loc: unknown, workspaceDir: string): string {
  if (!loc || typeof loc !== "object") return "(unknown location)";
  const l = loc as Record<string, unknown>;
  const uri = typeof l.uri === "string" ? l.uri : "";
  const range = l.range as { start?: { line?: number; character?: number } } | undefined;
  const line = (range?.start?.line ?? 0) + 1;
  const char = range?.start?.character ?? 0;
  // Strip file:// prefix and try to make relative to workspaceDir
  let filePath = uri.replace(/^file:\/\/\/?/, "").replace(/^\//, "").replace(/\//g, path.sep);
  try {
    const rel = path.relative(workspaceDir, filePath);
    if (!rel.startsWith("..")) filePath = rel;
  } catch {
    // keep absolute
  }
  return `${filePath}:${line}:${char}`;
}

/** Check if the language server binary is installed */
async function checkLspInstalled(language: SupportedLanguage): Promise<{ installed: boolean; version?: string; installHint: string }> {
  const binary =
    language === "python" ? "pylsp" : "typescript-language-server";
  const installHint =
    language === "python"
      ? "pip install python-lsp-server"
      : "npm install -g typescript-language-server typescript";

  try {
    const { stdout } = await execFileAsync(binary, ["--version"], { timeout: 3000 });
    return { installed: true, version: stdout.trim(), installHint };
  } catch {
    return { installed: false, installHint };
  }
}

export function createLSPTool(opts: CCToolOptions): CCAgentTool {
  return {
    name: "cc_lsp",
    label: "LSP",
    displaySummary: "IDE-level symbol analysis: definition, references, hover",
    description: `Language Server Protocol tool for IDE-level code intelligence.

WHEN TO USE:
- You need the exact definition location of a function, type, variable, or class.
- You need all places a symbol is used (before renaming or deleting it).
- You need the type signature of an expression without reading the whole file.

HOW TO USE:
1. First call with action="check" to verify the language server is installed.
2. Use cc_read to find the line/character of the symbol you want to analyze.
3. Call with action="definition"|"references"|"hover".

This is far more reliable than grep for finding declarations—it understands language semantics, not just text patterns.`,
    parameters: PARAMETERS as unknown as Record<string, unknown>,

    execute: async (_toolCallId, rawParams, signal) => {
      const params = rawParams as Params;

      const action = typeof params.action === "string" ? (params.action as LspAction) : undefined;
      if (!action || !["definition", "references", "hover", "check"].includes(action)) {
        return errorResult('action must be one of: "definition", "references", "hover", "check".');
      }

      const language: SupportedLanguage =
        params.language === "python"
          ? "python"
          : params.language === "javascript"
            ? "javascript"
            : "typescript";

      // ── action=check ───────────────────────────────────────────────────
      if (action === "check") {
        const result = await checkLspInstalled(language);
        if (result.installed) {
          return textResult(
            `✅ ${language} LSP is installed (${result.version}).\ncc_lsp is ready to use.`,
            { installed: true, language, version: result.version },
          );
        }
        return textResult(
          `⚠️ ${language} LSP binary not found.\nTo install it, run:\n  ${result.installHint}\n\nOnce installed, cc_lsp will automatically use it.`,
          { installed: false, language, install_hint: result.installHint },
        );
      }

      // ── Validate remaining params ──────────────────────────────────────
      const rawPath =
        typeof params.file_path === "string" ? params.file_path.trim() : undefined;
      if (!rawPath) {
        return errorResult("file_path is required for this action.");
      }
      const absPath = path.isAbsolute(rawPath)
        ? rawPath
        : path.resolve(opts.workspaceDir, rawPath);

      const line =
        typeof params.line === "number" && params.line >= 1
          ? Math.floor(params.line) - 1 // convert to 0-indexed for LSP
          : undefined;
      if (line === undefined) {
        return errorResult("line is required (1-indexed).");
      }
      const character =
        typeof params.character === "number" ? Math.floor(params.character) : 0;

      // ── Get or start LSP server ────────────────────────────────────────
      const serverInfo = await lspManager.getOrStart(opts.workspaceDir, language);
      if (!serverInfo) {
        const hint =
          language === "python"
            ? "pip install python-lsp-server"
            : "npm install -g typescript-language-server typescript";
        return errorResult(
          `${language} LSP server not available. Install it first:\n  ${hint}\n\nUse action="check" to verify installation.`,
        );
      }

      // ── Open file in LSP ───────────────────────────────────────────────
      let fileContent: string;
      try {
        fileContent = await fs.readFile(absPath, "utf-8");
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        return errorResult(`Cannot read file "${absPath}": ${msg}`);
      }

      const fileUri = toUri(absPath);
      try {
        await lspManager.openFile(serverInfo, fileUri, fileContent);
      } catch {
        // Non-fatal: LSP might already have the file open
      }

      const textDocumentPosition = {
        textDocument: { uri: fileUri },
        position: { line, character },
      };

      // ── Send LSP request ───────────────────────────────────────────────
      try {
        if (action === "definition") {
          const result = await serverInfo.connection.sendRequest(
            "textDocument/definition",
            textDocumentPosition,
          );
          const locations = Array.isArray(result)
            ? result
            : result
              ? [result]
              : [];
          if (locations.length === 0) {
            return textResult(
              `No definition found for symbol at ${absPath}:${line + 1}:${character}.\nTip: ensure the file is saved and the symbol is correctly spelled.`,
              { action, found: false },
            );
          }
          const formatted = locations
            .map((loc) => `  → ${formatLocation(loc, opts.workspaceDir)}`)
            .join("\n");
          return textResult(
            `Definition${locations.length > 1 ? "s" : ""} for symbol at ${path.relative(opts.workspaceDir, absPath)}:${line + 1}:${character}:\n${formatted}`,
            { action, locations, count: locations.length },
          );
        }

        if (action === "references") {
          const result = await serverInfo.connection.sendRequest("textDocument/references", {
            ...textDocumentPosition,
            context: { includeDeclaration: true },
          });
          const refs = Array.isArray(result) ? result : [];
          if (refs.length === 0) {
            return textResult(
              `No references found for symbol at ${absPath}:${line + 1}:${character}.`,
              { action, found: false },
            );
          }
          const formatted = refs
            .map((loc) => `  → ${formatLocation(loc, opts.workspaceDir)}`)
            .join("\n");
          return textResult(
            `${refs.length} reference${refs.length !== 1 ? "s" : ""} for symbol at ${path.relative(opts.workspaceDir, absPath)}:${line + 1}:${character}:\n${formatted}`,
            { action, count: refs.length, references: refs },
          );
        }

        if (action === "hover") {
          const result = await serverInfo.connection.sendRequest(
            "textDocument/hover",
            textDocumentPosition,
          ) as { contents?: unknown } | null;

          if (!result || !result.contents) {
            return textResult(
              `No hover information for symbol at ${absPath}:${line + 1}:${character}.`,
              { action, found: false },
            );
          }
          // Extract text from MarkedString | MarkupContent
          let text: string;
          if (typeof result.contents === "string") {
            text = result.contents;
          } else if (
            typeof result.contents === "object" &&
            "value" in result.contents
          ) {
            text = (result.contents as { value: string }).value;
          } else if (Array.isArray(result.contents)) {
            text = result.contents
              .map((c) => (typeof c === "string" ? c : (c as { value?: string }).value ?? ""))
              .join("\n");
          } else {
            text = JSON.stringify(result.contents);
          }
          return textResult(
            `Hover info at ${path.relative(opts.workspaceDir, absPath)}:${line + 1}:${character}:\n\`\`\`\n${text}\n\`\`\``,
            { action, hover_text: text },
          );
        }

        return errorResult(`Unknown action: ${action}`);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        return errorResult(
          `LSP request failed: ${msg}\nTip: try action="check" to verify the language server is working.`,
        );
      }
    },
  };
}
