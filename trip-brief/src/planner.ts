import type { ChatMessage, ToolCall, ToolSpec, Usage } from './types.js';

export interface PlannerReply {
  /** Final text, when the planner is done. */
  content: string | null;
  /** Native tool calls to run next. */
  toolCalls: ToolCall[];
  /** What this step was, for the trace: e.g. "weather -> geocode_city". */
  label: string;
  usage: Usage;
  latencyMs: number;
}

export interface Planner {
  /** Shown in /api/config and in the page footer. */
  name: string;
  /** True when this planner calls a real model. */
  usesModel: boolean;
  plan(messages: ChatMessage[], tools: ToolSpec[]): Promise<PlannerReply>;
}
