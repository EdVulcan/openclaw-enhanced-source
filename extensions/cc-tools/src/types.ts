/**
 * Shared types for cc-tools.
 *
 * These mirror the small subset of OpenClaw's tool surface that cc-tools needs,
 * without importing OpenClaw internals directly.
 */

export type AgentToolResultContent =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };

export type AgentToolResult = {
  content: AgentToolResultContent[];
  details?: unknown;
};

/** Minimal contract that OpenClaw expects from every tool. */
export type CCAgentTool = {
  name: string;
  label: string;
  displaySummary?: string;
  description: string;
  /** JSON Schema object passed directly to the LLM provider. */
  parameters: Record<string, unknown>;
  ownerOnly?: boolean;
  execute(
    toolCallId: string,
    params: unknown,
    signal?: AbortSignal,
  ): Promise<AgentToolResult>;
};

/**
 * Filesystem bridge used by cc-tools.
 *
 * Implementations receive absolute host workspace paths. In sandboxed sessions
 * OpenClaw adapts those paths to the underlying sandbox filesystem bridge.
 */
export type CCFileBridge = {
  readFile(absolutePath: string, signal?: AbortSignal): Promise<Buffer>;
  writeFile(
    absolutePath: string,
    content: Buffer | string,
    signal?: AbortSignal,
  ): Promise<void>;
  mkdirp?(absolutePath: string, signal?: AbortSignal): Promise<void>;
};

export type CCVerifyCommandResult = {
  status: "completed" | "failed";
  output: string;
  exitCode: number | null;
  timedOut?: boolean;
};

export type CCVerifyCommand = (params: {
  command: string;
  cwd: string;
  timeoutMs: number;
  signal?: AbortSignal;
}) => Promise<CCVerifyCommandResult>;

/** Options passed to every cc-tool factory. */
export type CCToolOptions = {
  /** The active workspace root directory for this agent session. */
  workspaceDir: string;
  /** Preferred filesystem bridge. */
  fileBridge?: CCFileBridge;
  /**
   * Deprecated compatibility alias for older integrations.
   * New callers should provide `fileBridge`.
   */
  sandboxFsBridge?: CCFileBridge;
  /** Optional verification runner backed by the host runtime. */
  verifyCommand?: CCVerifyCommand;
  /** The sandbox container root path (kept for compatibility with older callers). */
  sandboxRoot?: string;
};

export function textResult(text: string, details?: unknown): AgentToolResult {
  return {
    content: [{ type: "text", text }],
    details,
  };
}

export function errorResult(message: string): AgentToolResult {
  return textResult(`Error: ${message}`, { error: message });
}
