import { chat } from './llm.js';
import type { Planner } from './planner.js';

/**
 * Real model planner: sends the conversation and the tool schemas to any
 * OpenAI-compatible chat-completions endpoint and returns whatever the model
 * chose - native tool_calls, or a final answer.
 *
 * Used when LLM_API_KEY is set. The rest of the agent (loop, validation,
 * tracing, evals) is identical to the rule planner.
 */
export function createModelPlanner(): Planner {
  return {
    name: 'model',
    usesModel: true,
    async plan(messages, tools) {
      const reply = await chat(messages, tools);
      const calls = reply.message.tool_calls ?? [];
      const label = calls.length
        ? `chose ${calls.map((call) => call.function.name).join(', ')}`
        : 'answered';
      return {
        content: reply.message.content ?? null,
        toolCalls: calls,
        label,
        usage: reply.usage,
        latencyMs: reply.latencyMs,
      };
    },
  };
}
