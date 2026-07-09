import { execFile } from "node:child_process";
import { createMessageConnection } from "vscode-jsonrpc";
import {
  createServerSocketTransport,
} from "vscode-jsonrpc/node.js";

export type SupportedLanguage = "typescript" | "python" | "javascript";

type LSPServerInfo = {
  language: SupportedLanguage;
  workspaceDir: string;
  connection: ReturnType<typeof createMessageConnection>;
  initialized: boolean;
  lastUsed: number;
};

/** Maximum idle time before an LSP server is garbage-collected (10 minutes). */
const SERVER_TTL_MS = 10 * 60 * 1000;

function getServerBinary(language: SupportedLanguage): string {
  switch (language) {
    case "typescript":
    case "javascript":
      return "typescript-language-server";
    case "python":
      return "pylsp";
  }
}

function getLspServerArgs(language: SupportedLanguage): string[] {
  switch (language) {
    case "typescript":
    case "javascript":
      return ["--stdio"];
    case "python":
      return [];
  }
}

/**
 * Check if an LSP binary is available on PATH.
 */
async function binaryExists(bin: string): Promise<boolean> {
  return new Promise((resolve) => {
    execFile(bin, ["--version"], { timeout: 3000 }, (err) => {
      resolve(!err);
    });
  });
}

/**
 * LspManager maintains a pool of long-lived LSP server connections,
 * keyed by (workspaceDir + language).
 *
 * Uses vscode-jsonrpc to communicate via stdin/stdout (stdio transport).
 * This is the same approach used in cc-haha's LSPTool.
 */
export class LspManager {
  private servers = new Map<string, LSPServerInfo>();
  private gcTimer: ReturnType<typeof setInterval> | null = null;

  private serverKey(workspaceDir: string, language: SupportedLanguage): string {
    return `${language}:${workspaceDir}`;
  }

  /**
   * Get an existing LSP connection or start a new one.
   * Returns null if the required LSP binary is not installed.
   */
  async getOrStart(
    workspaceDir: string,
    language: SupportedLanguage,
  ): Promise<LSPServerInfo | null> {
    const key = this.serverKey(workspaceDir, language);
    const existing = this.servers.get(key);
    if (existing) {
      existing.lastUsed = Date.now();
      return existing;
    }

    const binary = getServerBinary(language);
    const available = await binaryExists(binary);
    if (!available) {
      return null;
    }

    try {
      // Spawn LSP server process communicating via stdio
      const { spawn } = await import("node:child_process");
      const proc = spawn(binary, getLspServerArgs(language), {
        cwd: workspaceDir,
        stdio: ["pipe", "pipe", "pipe"],
      });

      // Create vscode-jsonrpc connection over stdio
      const { StreamMessageReader, StreamMessageWriter } = await import(
        "vscode-jsonrpc/node.js"
      );
      const connection = createMessageConnection(
        new StreamMessageReader(proc.stdout!),
        new StreamMessageWriter(proc.stdin!),
      );
      connection.listen();

      // Send initialize request
      await connection.sendRequest("initialize", {
        processId: process.pid,
        rootUri: `file://${workspaceDir}`,
        capabilities: {
          textDocument: {
            definition: { dynamicRegistration: false },
            references: { dynamicRegistration: false },
            hover: { dynamicRegistration: false },
          },
          workspace: {
            workspaceFolders: true,
          },
        },
        workspaceFolders: [
          { uri: `file://${workspaceDir}`, name: "workspace" },
        ],
      });

      await connection.sendNotification("initialized", {});

      const info: LSPServerInfo = {
        language,
        workspaceDir,
        connection,
        initialized: true,
        lastUsed: Date.now(),
      };

      this.servers.set(key, info);
      this.ensureGC();
      return info;
    } catch {
      return null;
    }
  }

  /** Send textDocument/didOpen notification to ensure file is indexable. */
  async openFile(info: LSPServerInfo, fileUri: string, content: string): Promise<void> {
    const languageId =
      info.language === "python"
        ? "python"
        : info.language === "javascript"
          ? "javascript"
          : "typescript";

    await info.connection.sendNotification("textDocument/didOpen", {
      textDocument: {
        uri: fileUri,
        languageId,
        version: 1,
        text: content,
      },
    });
    // Small delay to let the language server index the file
    await new Promise((r) => setTimeout(r, 300));
  }

  /** Shutdown a specific server gracefully. */
  async shutdown(workspaceDir: string, language: SupportedLanguage): Promise<void> {
    const key = this.serverKey(workspaceDir, language);
    const info = this.servers.get(key);
    if (!info) return;
    try {
      await info.connection.sendRequest("shutdown", undefined);
      info.connection.sendNotification("exit", undefined);
      info.connection.dispose();
    } catch {
      // best-effort shutdown
    }
    this.servers.delete(key);
  }

  /** Shutdown all servers (called on process exit). */
  async shutdownAll(): Promise<void> {
    for (const [, info] of this.servers) {
      try {
        await info.connection.sendRequest("shutdown", undefined);
        info.connection.dispose();
      } catch {
        // best-effort
      }
    }
    this.servers.clear();
    if (this.gcTimer) {
      clearInterval(this.gcTimer);
      this.gcTimer = null;
    }
  }

  private ensureGC(): void {
    if (this.gcTimer) return;
    this.gcTimer = setInterval(() => this.gc(), 60_000);
  }

  private gc(): void {
    const now = Date.now();
    for (const [key, info] of this.servers) {
      if (now - info.lastUsed > SERVER_TTL_MS) {
        try {
          info.connection.sendRequest("shutdown", undefined).catch(() => {});
          info.connection.dispose();
        } catch {
          // ignore
        }
        this.servers.delete(key);
      }
    }
    if (this.servers.size === 0 && this.gcTimer) {
      clearInterval(this.gcTimer);
      this.gcTimer = null;
    }
  }
}

/** Global singleton LSP manager for the OpenClaw process. */
export const lspManager = new LspManager();

// Clean up on process exit
process.once("exit", () => {
  lspManager.shutdownAll().catch(() => {});
});
