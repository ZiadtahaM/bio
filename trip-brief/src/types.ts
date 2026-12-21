export interface ToolSpec {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface ToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

export interface AssistantMessage {
  role: 'assistant';
  content: string | null;
  tool_calls?: ToolCall[];
}

export type ChatMessage =
  | { role: 'system' | 'user'; content: string }
  | AssistantMessage
  | { role: 'tool'; content: string; tool_call_id: string; name?: string };

export interface Usage {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
}

export type StepKind = 'llm' | 'tool';

export interface Step {
  n: number;
  kind: StepKind;
  label: string;
  latency_ms: number;
  prompt_tokens?: number;
  completion_tokens?: number;
  args?: unknown;
  result_preview?: string;
  error?: string;
}

export interface RunResult {
  id: string;
  question: string;
  answer: string;
  steps: Step[];
  usage: Usage;
  cost_usd: number;
  latency_ms: number;
  model: string;
  created_at: string;
  error?: string;
}
