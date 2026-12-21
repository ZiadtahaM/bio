const env = (key: string): string | undefined => {
  const nodeProcess = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process;
  return nodeProcess?.env?.[key];
};

const num = (value: string | undefined, fallback: number): number => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
};

export const config = {
  baseUrl: env('LLM_BASE_URL') ?? 'https://api.groq.com/openai/v1',
  model: env('LLM_MODEL') ?? 'llama-3.3-70b-versatile',
  apiKey: env('LLM_API_KEY') ?? '',
  // List prices, USD per 1M tokens, used only to turn measured tokens into a dollar figure.
  priceInPerM: num(env('PRICE_IN_PER_M'), 0),
  priceOutPerM: num(env('PRICE_OUT_PER_M'), 0),
  port: num(env('PORT'), 7860),
  host: env('HOST') ?? '0.0.0.0',
  maxSteps: 6,
  requestTimeoutMs: 25_000,
  toolTimeoutMs: 10_000,
  maxQuestionsPerHour: 60,
} as const;
