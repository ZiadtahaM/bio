import type { Step } from './types.js';

/**
 * One JSON object per line on stdout, so a log collector or a human with `jq`
 * can read every step of every run.
 */
export function logStep(runId: string, step: Step): void {
  const line = {
    ts: new Date().toISOString(),
    run_id: runId,
    step: step.n,
    kind: step.kind,
    label: step.label,
    latency_ms: step.latency_ms,
    prompt_tokens: step.prompt_tokens,
    completion_tokens: step.completion_tokens,
    args: step.args,
    result_preview: step.result_preview,
    error: step.error,
  };
  console.log(JSON.stringify(line));
}

export function logRun(runId: string, payload: Record<string, unknown>): void {
  console.log(JSON.stringify({ ts: new Date().toISOString(), run_id: runId, ...payload }));
}
