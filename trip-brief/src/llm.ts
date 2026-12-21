import { config } from './config.js';
import type { AssistantMessage, ChatMessage, ToolSpec, Usage } from './types.js';

export class LLMError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
    this.name = 'LLMError';
  }
}

interface ChatResponse {
  message: AssistantMessage;
  usage: Usage;
  latencyMs: number;
}

/** One chat-completions call against any OpenAI-compatible endpoint. */
export async function chat(messages: ChatMessage[], tools: ToolSpec[]): Promise<ChatResponse> {
  if (!config.apiKey) throw new LLMError('LLM_API_KEY is not set');

  const started = Date.now();
  let response: Response;
  try {
    response = await fetch(`${config.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify({
        model: config.model,
        messages,
        tools,
        tool_choice: 'auto',
        temperature: 0,
        max_tokens: 700,
      }),
      signal: AbortSignal.timeout(config.requestTimeoutMs),
    });
  } catch (error) {
    throw new LLMError(`LLM request failed: ${(error as Error).message}`);
  }

  const body = await response.text();
  if (!response.ok) {
    throw new LLMError(`LLM HTTP ${response.status}: ${body.slice(0, 300)}`, response.status);
  }

  let parsed: any;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw new LLMError(`LLM returned non-JSON: ${body.slice(0, 200)}`);
  }

  const message = parsed?.choices?.[0]?.message;
  if (!message) throw new LLMError('LLM returned no choices');

  const usage: Usage = {
    prompt_tokens: parsed?.usage?.prompt_tokens ?? 0,
    completion_tokens: parsed?.usage?.completion_tokens ?? 0,
    total_tokens: parsed?.usage?.total_tokens ?? 0,
  };

  return { message: message as AssistantMessage, usage, latencyMs: Date.now() - started };
}
