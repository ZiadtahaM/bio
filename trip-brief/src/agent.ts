import { config } from './config.js';
import { costUsd } from './pricing.js';
import { runTool, TOOL_SPECS } from './tools.js';
import { logRun, logStep } from './trace.js';
import type { Planner } from './planner.js';
import type { ChatMessage, RunResult, Step, Usage } from './types.js';

function newRunId(): string {
  const globalCrypto = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (globalCrypto?.randomUUID) return `run_${globalCrypto.randomUUID().slice(0, 8)}`;
  return `run_${Math.random().toString(36).slice(2, 10)}`;
}

function systemPrompt(): string {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(new Date());
  return [
    'You are Trip Brief, a small travel-prep assistant.',
    `Today is ${today}.`,
    'You answer ONLY from tool results in this conversation.',
    '- Never state a temperature, forecast, exchange rate, price or country fact that did not come from a tool result here.',
    '- City questions: call geocode_city first. If several places match and the user did not say which, say which one you picked or ask.',
    '- Weather: call get_forecast with the latitude and longitude from geocode_city.',
    '- Money: call convert_currency and report the rate with its date.',
    '- Country facts: call country_facts.',
    '- If a tool fails or finds nothing, say plainly that you could not verify it. Do not guess.',
    '- You cannot book, buy, reserve or change anything.',
    '- Answer in the user\'s language, under 120 words. No preamble.',
  ].join('\n');
}

const TOOL_RESULT_CHAR_LIMIT = 2000;

/**
 * The agent loop: ask the planner what to do, run the tools it asks for, feed
 * the results back, repeat until it answers or the step limit is reached.
 * Every step is traced.
 */
export async function answer(
  question: string,
  planner: Planner,
  options: { runId?: string; maxSteps?: number } = {},
): Promise<RunResult> {
  const runId = options.runId ?? newRunId();
  const maxSteps = options.maxSteps ?? config.maxSteps;
  const started = Date.now();
  const messages: ChatMessage[] = [
    { role: 'system', content: systemPrompt() },
    { role: 'user', content: question },
  ];
  const steps: Step[] = [];
  let stepNumber = 0;
  const usage: Usage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
  let answerText = '';
  let error: string | undefined;

  for (let n = 1; n <= maxSteps; n += 1) {
    let planned;
    try {
      planned = await planner.plan(messages, TOOL_SPECS);
    } catch (caught) {
      error = (caught as Error).message;
      stepNumber += 1;
      const step: Step = { n: stepNumber, kind: 'llm', label: 'planner failed', latency_ms: 0, error };
      steps.push(step);
      logStep(runId, step);
      break;
    }

    usage.prompt_tokens += planned.usage.prompt_tokens;
    usage.completion_tokens += planned.usage.completion_tokens;
    usage.total_tokens += planned.usage.total_tokens;

    stepNumber += 1;
    const llmStep: Step = {
      n: stepNumber,
      kind: 'llm',
      label: `${planner.name}: ${planned.label}`,
      latency_ms: planned.latencyMs,
      prompt_tokens: planned.usage.prompt_tokens || undefined,
      completion_tokens: planned.usage.completion_tokens || undefined,
    };
    steps.push(llmStep);
    logStep(runId, llmStep);

    if (planned.toolCalls.length === 0) {
      answerText = (planned.content ?? '').trim();
      break;
    }

    messages.push({
      role: 'assistant',
      content: planned.content ?? null,
      tool_calls: planned.toolCalls,
    });

    for (const toolCall of planned.toolCalls) {
      const toolStarted = Date.now();
      let parsedArgs: unknown = {};
      let parseError: string | undefined;
      try {
        parsedArgs = toolCall.function.arguments ? JSON.parse(toolCall.function.arguments) : {};
      } catch {
        parseError = 'arguments were not valid JSON';
      }

      const outcome = parseError
        ? { ok: false as const, error: parseError }
        : await runTool(toolCall.function.name, parsedArgs);
      const payload = outcome.ok ? { ok: true, result: outcome.result } : { ok: false, error: outcome.error };
      const serialized = JSON.stringify(payload);
      const preview =
        serialized.length > TOOL_RESULT_CHAR_LIMIT ? `${serialized.slice(0, TOOL_RESULT_CHAR_LIMIT)}...[truncated]` : serialized;

      stepNumber += 1;
      const toolStep: Step = {
        n: stepNumber,
        kind: 'tool',
        label: toolCall.function.name,
        latency_ms: Date.now() - toolStarted,
        args: parsedArgs,
        result_preview: preview,
        error: outcome.ok ? undefined : outcome.error,
      };
      steps.push(toolStep);
      logStep(runId, toolStep);

      messages.push({ role: 'tool', tool_call_id: toolCall.id, name: toolCall.function.name, content: preview });
    }

    if (n === maxSteps) error = `stopped after ${maxSteps} steps without a final answer`;
  }

  const result: RunResult = {
    id: runId,
    question,
    answer: answerText || (error ? `The agent could not finish: ${error}` : 'No answer produced.'),
    steps,
    usage,
    cost_usd: costUsd(usage),
    latency_ms: Date.now() - started,
    model: planner.usesModel ? config.model : `rule planner (${planner.name})`,
    created_at: new Date().toISOString(),
    error,
  };

  logRun(runId, {
    kind: 'run',
    planner: planner.name,
    question: question.slice(0, 200),
    steps: steps.length,
    tool_calls: steps.filter((step) => step.kind === 'tool').map((step) => step.label),
    prompt_tokens: usage.prompt_tokens,
    completion_tokens: usage.completion_tokens,
    cost_usd: result.cost_usd,
    latency_ms: result.latency_ms,
    error,
  });

  return result;
}
