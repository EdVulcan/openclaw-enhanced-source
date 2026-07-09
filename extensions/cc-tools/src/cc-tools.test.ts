import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CCFileBridge } from "./types.js";
import { createFileReadTool } from "./tools/FileReadTool.js";
import { createFileWriteTool } from "./tools/FileWriteTool.js";
import { createTodoWriteTool } from "./tools/PlanModeTool.js";
import { createVerifyCodeTool } from "./tools/VerifyCodeTool.js";

const tempDirs: string[] = [];

async function createWorkspace(): Promise<string> {
  const workspaceDir = await fs.mkdtemp(path.join(os.tmpdir(), "openclaw-cc-tools-"));
  tempDirs.push(workspaceDir);
  return workspaceDir;
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map(async (dir) => {
      await fs.rm(dir, { recursive: true, force: true });
    }),
  );
});

describe("cc-tools file access", () => {
  it("reads files inside the workspace and renders the fixed line range header", async () => {
    const workspaceDir = await createWorkspace();
    const filePath = path.join(workspaceDir, "src", "index.ts");
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, "first line\nsecond line\nthird line\n", "utf-8");

    const tool = createFileReadTool({ workspaceDir });
    const result = await tool.execute("read-1", {
      file_path: "src/index.ts",
      start_line: 1,
      end_line: 2,
    });
    const text = result.content[0]?.type === "text" ? result.content[0].text : "";

    expect(text).toContain(`File: ${filePath} (4 total lines, showing 1-2)`);
    expect(text).toContain("     1 | first line");
    expect(text).toContain("     2 | second line");
  });

  it("rejects reads that escape the workspace root", async () => {
    const workspaceDir = await createWorkspace();
    const outsidePath = path.resolve(workspaceDir, "..", "outside.txt");
    await fs.writeFile(outsidePath, "nope", "utf-8");

    const tool = createFileReadTool({ workspaceDir });
    const result = await tool.execute("read-2", { file_path: outsidePath });
    const text = result.content[0]?.type === "text" ? result.content[0].text : "";

    expect(text).toContain("Error: Path escapes the workspace root");
  });

  it("writes files through the injected bridge", async () => {
    const workspaceDir = await createWorkspace();
    const writeFile = vi.fn(async () => {});
    const bridge: CCFileBridge = {
      readFile: vi.fn(async () => Buffer.from("")),
      writeFile,
      mkdirp: vi.fn(async () => {}),
    };

    const tool = createFileWriteTool({ workspaceDir, fileBridge: bridge });
    await tool.execute("write-1", { file_path: "nested/file.txt", content: "hello" });

    expect(writeFile).toHaveBeenCalledWith(
      path.join(workspaceDir, "nested", "file.txt"),
      "hello",
      undefined,
    );
  });
});

describe("cc_todo_write", () => {
  it("persists the todo file through the workspace bridge", async () => {
    const workspaceDir = await createWorkspace();
    const mkdirp = vi.fn(async () => {});
    const writeFile = vi.fn(async () => {});
    const bridge: CCFileBridge = {
      readFile: vi.fn(async () => Buffer.from("")),
      writeFile,
      mkdirp,
    };

    const tool = createTodoWriteTool({ workspaceDir, fileBridge: bridge });
    await tool.execute("todo-1", {
      todos: [
        { id: "task-1", description: "Investigate bridge wiring", status: "in_progress" },
      ],
    });

    expect(mkdirp).toHaveBeenCalledWith(path.join(workspaceDir, ".openclaw"), undefined);
    expect(writeFile).toHaveBeenCalledWith(
      path.join(workspaceDir, ".openclaw", "cc-todo.md"),
      expect.stringContaining("[>] **task-1**: Investigate bridge wiring"),
      undefined,
    );
  });
});

describe("cc_verify", () => {
  it("dispatches verification through the injected runtime", async () => {
    const workspaceDir = await createWorkspace();
    const verifyCommand = vi.fn(async () => ({
      status: "failed" as const,
      output: "lint failed",
      exitCode: 2,
      timedOut: false,
    }));

    const tool = createVerifyCodeTool({ workspaceDir, verifyCommand });
    const result = await tool.execute("verify-1", {
      command: "npm run lint",
      context: "updated the bridge",
    });
    const text = result.content[0]?.type === "text" ? result.content[0].text : "";

    expect(verifyCommand).toHaveBeenCalledWith({
      command: "npm run lint",
      cwd: workspaceDir,
      timeoutMs: 120000,
      signal: undefined,
    });
    expect(text).toContain("Verification FAILED");
    expect(text).toContain("lint failed");
    expect(text).not.toContain("sh -c");
  });

  it("blocks immediately when retry budget is exhausted", async () => {
    const workspaceDir = await createWorkspace();
    const tool = createVerifyCodeTool({
      workspaceDir,
      verifyCommand: async () => ({
        status: "failed",
        output: "tests timed out",
        exitCode: 124,
        timedOut: true,
      }),
    });

    const result = await tool.execute("verify-2", {
      command: "npm test",
      max_retries: 0,
    });
    const text = result.content[0]?.type === "text" ? result.content[0].text : "";

    expect(text).toContain("Verification BLOCKED");
    expect(text).toContain("tests timed out");
  });
});
