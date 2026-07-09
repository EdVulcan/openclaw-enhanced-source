import path from "node:path";
import {
  ensureWorkspaceDirectory,
  writeWorkspaceTextFile,
} from "../fs-bridge.js";
import type { CCAgentTool, CCToolOptions } from "../types.js";
import { errorResult, textResult } from "../types.js";

const ENTER_PARAMETERS = {
  type: "object",
  properties: {
    plan_summary: {
      type: "string",
      description:
        "A brief summary of what you plan to do before entering planning mode. This forces structured thinking before writing any code.",
    },
  },
  required: ["plan_summary"],
  additionalProperties: false,
} as const;

const EXIT_PARAMETERS = {
  type: "object",
  properties: {
    confirmed_plan: {
      type: "string",
      description:
        "The final confirmed plan you will execute. This becomes the active task description.",
    },
  },
  required: ["confirmed_plan"],
  additionalProperties: false,
} as const;

const TODO_PARAMETERS = {
  type: "object",
  properties: {
    todos: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string", description: "Short unique identifier, e.g. task-1" },
          description: { type: "string", description: "What needs to be done" },
          status: {
            type: "string",
            enum: ["pending", "in_progress", "done"],
            description: "Current status of this task",
          },
        },
        required: ["id", "description", "status"],
      },
      description: "The complete current task list (replaces the previous list entirely).",
    },
  },
  required: ["todos"],
  additionalProperties: false,
} as const;

type TodoItem = { id: string; description: string; status: "pending" | "in_progress" | "done" };

function getTodoPath(workspaceDir: string): string {
  return path.join(workspaceDir, ".openclaw", "cc-todo.md");
}

function renderTodos(todos: TodoItem[]): string {
  const lines = ["# CC-Tools Task List", ""];
  for (const todo of todos) {
    const icon =
      todo.status === "done" ? "[x]" : todo.status === "in_progress" ? "[>]" : "[ ]";
    lines.push(`${icon} **${todo.id}**: ${todo.description}`);
  }
  return lines.join("\n");
}

export function createEnterPlanModeTool(_opts: CCToolOptions): CCAgentTool {
  return {
    name: "cc_plan_enter",
    label: "Enter Plan Mode",
    displaySummary: "Enter planning mode before writing code",
    description: `Enter planning mode. Call this BEFORE starting any multi-step coding task.

In planning mode you MUST:
1. Think through all files that need changing.
2. Identify dependencies and blast-radius.
3. List the ordered steps.
4. Use cc_todo_write to record your task list.

Only call cc_plan_exit when the plan is fully formed and you are ready to execute.

Do NOT create, edit, or delete any source files while in planning mode.`,
    parameters: ENTER_PARAMETERS as unknown as Record<string, unknown>,
    execute: async (_toolCallId, rawParams) => {
      const params = rawParams as { plan_summary?: unknown };
      const summary =
        typeof params.plan_summary === "string" ? params.plan_summary.trim() : "";
      return textResult(
        `Planning mode entered.\n\nPlan summary recorded:\n${summary}\n\nNext steps:\n1. Use cc_glob / cc_grep / cc_read to understand the codebase.\n2. Use cc_todo_write to write your task list.\n3. Call cc_plan_exit when ready to execute.`,
        { mode: "planning", plan_summary: summary },
      );
    },
  };
}

export function createExitPlanModeTool(_opts: CCToolOptions): CCAgentTool {
  return {
    name: "cc_plan_exit",
    label: "Exit Plan Mode",
    displaySummary: "Exit planning mode and begin execution",
    description: `Exit planning mode and begin code execution.

Call this after cc_plan_enter and cc_todo_write, when you have a crisp, confirmed plan.
After exiting, execute the plan step-by-step using cc_read, cc_edit, cc_write, and the exec tool.
After each step, update the task list with cc_todo_write so progress is tracked.`,
    parameters: EXIT_PARAMETERS as unknown as Record<string, unknown>,
    execute: async (_toolCallId, rawParams) => {
      const params = rawParams as { confirmed_plan?: unknown };
      const plan =
        typeof params.confirmed_plan === "string" ? params.confirmed_plan.trim() : "";
      return textResult(
        `Planning mode exited. Executing plan:\n\n${plan}\n\nRemember:\n- Update cc_todo_write after each completed step.\n- Use cc_edit (not cc_write) for existing files.\n- Run tests/lint after significant changes.`,
        { mode: "execution", confirmed_plan: plan },
      );
    },
  };
}

export function createTodoWriteTool(opts: CCToolOptions): CCAgentTool {
  return {
    name: "cc_todo_write",
    label: "Write Todo List",
    displaySummary: "Write/update the task checklist for the current coding job",
    description: `Persist a structured task list to ".openclaw/cc-todo.md" in the workspace.

Use this to:
- Record your plan during planning mode.
- Update task status (pending -> in_progress -> done) as you work.
- Track multi-step jobs across multiple tool calls.

Always keep this list up-to-date. Never mark incomplete work as "done".`,
    parameters: TODO_PARAMETERS as unknown as Record<string, unknown>,
    execute: async (_toolCallId, rawParams, signal) => {
      const params = rawParams as { todos?: unknown };

      if (!Array.isArray(params.todos)) {
        return errorResult("todos must be an array.");
      }

      const todos: TodoItem[] = [];
      for (const item of params.todos) {
        if (
          typeof item === "object" &&
          item !== null &&
          typeof (item as Record<string, unknown>).id === "string" &&
          typeof (item as Record<string, unknown>).description === "string"
        ) {
          const it = item as Record<string, unknown>;
          const status =
            it.status === "done"
              ? "done"
              : it.status === "in_progress"
                ? "in_progress"
                : "pending";
          todos.push({ id: String(it.id), description: String(it.description), status });
        }
      }

      if (todos.length === 0) {
        return errorResult("todos array must contain at least one valid item.");
      }

      const todoPath = getTodoPath(opts.workspaceDir);
      const content = renderTodos(todos);

      try {
        await ensureWorkspaceDirectory(opts, path.dirname(todoPath), signal);
        await writeWorkspaceTextFile(opts, todoPath, content, signal);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        return errorResult(`Cannot write todo file: ${msg}`);
      }

      const counts = {
        done: todos.filter((t) => t.status === "done").length,
        in_progress: todos.filter((t) => t.status === "in_progress").length,
        pending: todos.filter((t) => t.status === "pending").length,
      };

      return textResult(
        `Todo list updated (${todos.length} items: done=${counts.done}, in_progress=${counts.in_progress}, pending=${counts.pending}).\nStored at: ${todoPath}\n\n${content}`,
        { todo_path: todoPath, counts, total: todos.length },
      );
    },
  };
}
