import type { AgentMessage } from "@mariozechner/pi-agent-core";
import type { TextContent } from "@mariozechner/pi-ai";
import { getToolResultTextLength } from "./tool-result-truncation.js";
import { log } from "./logger.js";

const DEFAULT_PROTECT_RECENT_ASSISTANT_TURNS = 3;
const MICROCOMPACT_THRESHOLD_CHARS = 1000;

/**
 * Microcompact compresses historical tool_result messages in-memory before sending
 * to the LLM. It replaces large raw outputs with a short structural placeholder
 * if the tool execution happened several turns ago.
 * This does not modify the persisted session JSONL logs, acting purely as a
 * read-time filter to aggressively reclaim token budget from past tool executions.
 */
export function applyMicrocompact(
    messages: AgentMessage[],
    protectRecentTurns = DEFAULT_PROTECT_RECENT_ASSISTANT_TURNS
): { messages: AgentMessage[], changed: boolean } {
  let changed = false;

  // 1. Identify the boundary protecting recent dialogue
  let assistantCount = 0;
  let protectBoundaryIndex = 0;

  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (msg && (msg as any).role === "assistant") {
      assistantCount++;
      if (assistantCount > protectRecentTurns) {
        protectBoundaryIndex = i;
        break;
      }
    }
  }

  // If no historical message lies beyond the protection window, exit early.
  if (assistantCount <= protectRecentTurns) {
     return { messages, changed };
  }

  const result = messages.map((msg, idx) => {
    // Only compress tool results outside the recent protection boundary
    if (idx > protectBoundaryIndex) {
      return msg;
    }

    if (!msg || (msg as any).role !== "toolResult") {
      return msg;
    }

    const textLength = getToolResultTextLength(msg);
    if (textLength <= MICROCOMPACT_THRESHOLD_CHARS) {
       return msg;
    }

    // Shrink text blocks larger than the threshold
    const msgObj = msg as any;
    const newContent = Array.isArray(msgObj.content) ? msgObj.content.map((block: any) => {
      if (block && block.type === "text" && typeof block.text === "string" && block.text.length > MICROCOMPACT_THRESHOLD_CHARS) {
        changed = true;
        const toolName = msgObj.name || msgObj.toolName || "unknown_tool";

        return {
           ...block,
           text: `[Microcompact: Historical execution result for tool '${toolName}', ${block.text.length} chars elided to preserve token budget. Execution succeeded and details are structurally preserved but content removed.]`
        };
      }
      return block;
    }) : msgObj.content;

    return { ...msgObj, content: newContent } as AgentMessage;
  });

  if (changed) {
    let oldChars = 0;
    let newChars = 0;
    for(let i=0; i<messages.length; i++) {
        if((messages[i] as any).role === "toolResult") oldChars += getToolResultTextLength(messages[i]);
        if((result[i] as any).role === "toolResult") newChars += getToolResultTextLength(result[i]);
    }
    log.info(`[microcompact] Compressed historical tool results: reclaimed \${oldChars - newChars} characters in memory representation.`);
  }

  return { messages: result, changed };
}
