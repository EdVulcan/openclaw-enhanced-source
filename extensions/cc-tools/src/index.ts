/**
 * @openclaw/cc-tools
 *
 * Claude Code-grade engineering tools for OpenClaw.
 *
 * Exported tools:
 *   cc_read          – Precision file reading with line ranges
 *   cc_edit          – Surgical string replacement (no full overwrite)
 *   cc_write         – Full file creation or overwrite (for new files)
 *   cc_glob          – Glob file search
 *   cc_grep          – Regex/literal content search (uses ripgrep when available)
 *   cc_plan_enter    – Enter structured planning mode
 *   cc_plan_exit     – Exit planning mode and begin execution
 *   cc_todo_write    – Persist the task checklist
 *   cc_lsp           – LSP: definition / references / hover
 *   cc_verify        – Run tests/lint with circuit-breaker retry logic
 */

import type { CCAgentTool, CCToolOptions } from "./types.js";
import { createFileReadTool } from "./tools/FileReadTool.js";
import { createFileEditTool } from "./tools/FileEditTool.js";
import { createFileWriteTool } from "./tools/FileWriteTool.js";
import { createGlobTool } from "./tools/GlobTool.js";
import { createGrepTool } from "./tools/GrepTool.js";
import {
  createEnterPlanModeTool,
  createExitPlanModeTool,
  createTodoWriteTool,
} from "./tools/PlanModeTool.js";
import { createLSPTool } from "./lsp/LSPTool.js";
import { createVerifyCodeTool } from "./tools/VerifyCodeTool.js";

export type { CCAgentTool, CCToolOptions } from "./types.js";

export type CreateCCToolsOptions = CCToolOptions & {
  /**
   * Whether to include the LSP tool. Default: true.
   * The tool auto-detects if the language server binary is installed.
   * If not installed, cc_lsp gracefully returns an installation hint.
   */
  enableLSP?: boolean;

  /**
   * Whether to include the TDD verification tool. Default: true.
   */
  enableVerify?: boolean;
};

/**
 * Create all cc-tools and return them as an array of OpenClaw-compatible
 * AnyAgentTool objects. Drop these into createOpenClawCodingTools() to
 * give OpenClaw Claude Code-grade engineering capabilities.
 */
export function createCCTools(options: CreateCCToolsOptions): CCAgentTool[] {
  const opts: CCToolOptions = {
    workspaceDir: options.workspaceDir,
    fileBridge: options.fileBridge ?? options.sandboxFsBridge,
    sandboxFsBridge: options.fileBridge ?? options.sandboxFsBridge,
    verifyCommand: options.verifyCommand,
    sandboxRoot: options.sandboxRoot,
  };

  const tools: CCAgentTool[] = [
    // ── File I/O ────────────────────────────────────────────────────────
    createFileReadTool(opts),
    createFileEditTool(opts),
    createFileWriteTool(opts),

    // ── Codebase navigation ─────────────────────────────────────────────
    createGlobTool(opts),
    createGrepTool(opts),

    // ── Planning & task tracking ────────────────────────────────────────
    createEnterPlanModeTool(opts),
    createExitPlanModeTool(opts),
    createTodoWriteTool(opts),
  ];

  // ── LSP (optional, auto-detects binary) ─────────────────────────────
  if (options.enableLSP !== false) {
    tools.push(createLSPTool(opts));
  }

  // ── TDD verification (optional) ──────────────────────────────────────
  if (options.enableVerify !== false) {
    tools.push(createVerifyCodeTool(opts));
  }

  return tools;
}
