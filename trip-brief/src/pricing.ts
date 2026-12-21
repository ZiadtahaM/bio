import { config } from './config.js';
import type { Usage } from './types.js';

export function costUsd(usage: Usage): number {
  const input = (usage.prompt_tokens / 1_000_000) * config.priceInPerM;
  const output = (usage.completion_tokens / 1_000_000) * config.priceOutPerM;
  return Number((input + output).toFixed(6));
}
