import type { CCAgentTool, CCToolOptions } from "../types.js";
import { textResult } from "../types.js";

const MAX_RETRIES = 3;
const VERIFY_TIMEOUT_MS = 120_000;

const PARAMETERS = {
  type: "object",
  properties: {
    command: {
      type: "string",
      description:
        'The verification command to run, e.g. "npm test", "pytest tests/", "npm run lint".',
    },
    context: {
      type: "string",
      description: "Brief description of what was changed (for logging purposes).",
    },
    max_retries: {
      type: "number",
      description: `Max retry budget to report back to the model. Default: ${MAX_RETRIES}. Must be 0-5.`,
    },
  },
  required: ["command"],
  additionalProperties: false,
} as const;

type Params = {
  command?: unknown;
  context?: unknown;
  max_retries?: unknown;
};

type VerifyResult =
  | { verified: true; output: string; attempts: number }
  | {
      verified: false;
      blocked: boolean;
      error?: string;
      output: string;
      attempts: number;
      exit_code?: number | null;
      timed_out?: boolean;
    };

export function createVerifyCodeTool(opts: CCToolOptions): CCAgentTool {
  return {
    name: "cc_verify",
    label: "Verify Code",
    displaySummary: "Run tests/lint to verify a code change",
    description: `Run a verification command (tests, lint, build) to confirm a code change is correct.

This tool implements the "Evidence Before Report" principle:
- A change is only complete when tests pass.
- If the command fails, the error output is returned for the model to diagnose and fix.
- If the retry budget is exhausted, it returns blocked=true so the user is notified.

WHEN TO USE:
- After every meaningful code edit (not just cosmetic changes).
- Before announcing a task as complete.

WHAT NOT TO DO:
- Do not claim success without running this tool.
- Do not loop more than max_retries times on the same failure; escalate to the user.`,
    parameters: PARAMETERS as unknown as Record<string, unknown>,

    execute: async (_toolCallId, rawParams, signal) => {
      const params = rawParams as Params;
      const command =
        typeof params.command === "string" ? params.command.trim() : undefined;
      if (!command) {
        return textResult("Error: command is required.", { verified: false, blocked: true });
      }

      if (!opts.verifyCommand) {
        return textResult("Error: verification runtime is unavailable for this session.", {
          verified: false,
          blocked: true,
        });
      }

      const context =
        typeof params.context === "string" ? params.context.trim() : "";
      const maxRetries =
        typeof params.max_retries === "number"
          ? Math.min(5, Math.max(0, Math.floor(params.max_retries)))
          : MAX_RETRIES;

      const attempts = 1;
      const { status, output, exitCode, timedOut } = await opts.verifyCommand({
        command,
        cwd: opts.workspaceDir,
        timeoutMs: VERIFY_TIMEOUT_MS,
        signal,
      });

      if (status === "completed" || exitCode === 0) {
        const result: VerifyResult = {
          verified: true,
          output: output || "(command produced no output)",
          attempts,
        };
        return textResult(
          `Verification PASSED (attempt ${attempts}/${maxRetries + 1}).\nCommand: ${command}\n${context ? `Context: ${context}\n` : ""}Output:\n${output || "(no output)"}`,
          result,
        );
      }

      const blocked = maxRetries <= 0;
      const result: VerifyResult = {
        verified: false,
        blocked,
        error: blocked
          ? `Verification failed after ${attempts} attempt(s). Exit code: ${exitCode ?? "unknown"}.`
          : undefined,
        output,
        attempts,
        exit_code: exitCode,
        timed_out: timedOut,
      };

      return textResult(
        blocked
          ? `Verification BLOCKED after ${attempts} attempt(s).\nCommand: ${command}\n${context ? `Context: ${context}\n` : ""}This failure requires user intervention.\n\nLast error output:\n${output || "(no output)"}\n\nPlease report this to the user and do not attempt further automatic retries.`
          : `Verification FAILED (attempt ${attempts}/${maxRetries + 1}).\nCommand: ${command}\n${context ? `Context: ${context}\n` : ""}Exit code: ${exitCode ?? "unknown"}${timedOut ? " (timed out)" : ""}\n\nError output:\n${output || "(no output)"}\n\nFix the issue and call cc_verify again. Attempts remaining: ${maxRetries}.`,
        result,
      );
    },
  };
}
