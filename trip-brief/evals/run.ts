import './stub-env.js';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { answer } from '../src/agent.js';
import { createModelPlanner } from '../src/planner.model.js';
import { rulePlanner } from '../src/planner.rules.js';
import { installFakeModel } from './fake-model.js';
import type { Planner } from '../src/planner.js';
import type { RunResult } from '../src/types.js';

interface EvalCase {
  id: string;
  question: string;
  tools_include?: string[];
  tools_exclude?: string[];
  answer_match?: string[];
  answer_not_match?: string[];
  min_error_steps?: number;
  only_in?: string;
  why?: string;
}

interface CaseOutcome {
  id: string;
  question: string;
  passed: boolean;
  tools: string[];
  failures: string[];
  latency_ms: number;
  tokens: number;
  cost_usd: number;
  answer: string;
  error?: string;
  errorSteps: number;
}

const args = process.argv.slice(2);
const mode = args.find((arg) => arg.startsWith('--mode='))?.split('=')[1] ?? 'rules';
const only = args.find((arg) => arg.startsWith('--only='))?.split('=')[1];

let planner: Planner;
let plannerLabel = 'rules';
if (mode === 'model') {
  planner = createModelPlanner();
  plannerLabel = 'model';
} else if (mode === 'stub') {
  // Same model planner, same loop, same evals - only the transport is scripted.
  const stub = installFakeModel();
  planner = createModelPlanner();
  plannerLabel = 'model (stub transport)';
  process.on('exit', () => stub.restore());
} else {
  planner = rulePlanner;
}
const casesPath = fileURLToPath(new URL('./cases.json', import.meta.url));
const allCases = JSON.parse(readFileSync(casesPath, 'utf8')) as EvalCase[];
const cases = allCases
  .filter((testCase) => !testCase.only_in || testCase.only_in === mode)
  .filter((testCase) => !only || testCase.id === only);
const skipped = allCases.length - cases.length;

function check(testCase: EvalCase, run: RunResult): string[] {
  const failures: string[] = [];
  const tools = run.steps.filter((step) => step.kind === 'tool').map((step) => step.label);

  for (const tool of testCase.tools_include ?? []) {
    if (!tools.includes(tool)) failures.push(`expected tool ${tool}, tools used: [${tools.join(', ') || 'none'}]`);
  }
  for (const tool of testCase.tools_exclude ?? []) {
    if (tools.includes(tool)) failures.push(`tool ${tool} should not have been used`);
  }
  for (const pattern of testCase.answer_match ?? []) {
    if (!new RegExp(pattern, 'i').test(run.answer)) failures.push(`answer does not match /${pattern}/i`);
  }
  for (const pattern of testCase.answer_not_match ?? []) {
    if (new RegExp(pattern, 'i').test(run.answer)) failures.push(`answer matches banned /${pattern}/i`);
  }
  if (testCase.min_error_steps != null) {
    const errorSteps = run.steps.filter((step) => step.kind === 'tool' && step.error).length;
    if (errorSteps < testCase.min_error_steps) {
      failures.push(`expected at least ${testCase.min_error_steps} tool error step(s), saw ${errorSteps}`);
    }
  }
  return failures;
}

async function main(): Promise<void> {
  const startedAt = new Date();
  console.log(`Trip Brief evals | planner: ${plannerLabel} | cases: ${cases.length}${skipped ? ` (${skipped} skipped: other mode only)` : ''} | ${startedAt.toISOString()}`);
  console.log('-'.repeat(96));

  const outcomes: CaseOutcome[] = [];
  for (const testCase of cases) {
    let run: RunResult;
    try {
      run = await answer(testCase.question, planner, { runId: `eval_${testCase.id}` });
    } catch (error) {
      outcomes.push({
        id: testCase.id,
        question: testCase.question,
        passed: false,
        tools: [],
        failures: [`threw: ${(error as Error).message}`],
        latency_ms: 0,
        tokens: 0,
        cost_usd: 0,
        answer: '',
        errorSteps: 0,
      });
      console.log(`ERROR ${testCase.id.padEnd(22)} ${(error as Error).message}`);
      continue;
    }

    const failures = check(testCase, run);
    const tools = run.steps.filter((step) => step.kind === 'tool').map((step) => step.label);
    outcomes.push({
      id: testCase.id,
      question: testCase.question,
      passed: failures.length === 0,
      tools,
      failures,
      latency_ms: run.latency_ms,
      tokens: run.usage.total_tokens,
      cost_usd: run.cost_usd,
      answer: run.answer,
      error: run.error,
      errorSteps: run.steps.filter((step) => step.kind === 'tool' && step.error).length,
    });

    const status = failures.length === 0 ? 'PASS' : 'FAIL';
    console.log(`${status}  ${testCase.id.padEnd(22)} tools: ${(tools.join(', ') || 'none').padEnd(42)} ${String(run.latency_ms).padStart(5)} ms`);
    for (const failure of failures) console.log(`        - ${failure}`);
    if (run.error) console.log(`        - run error: ${run.error}`);
  }

  const passed = outcomes.filter((outcome) => outcome.passed).length;
  const toolCalls = outcomes.reduce((sum, outcome) => sum + outcome.tools.length, 0);
  const tokens = outcomes.reduce((sum, outcome) => sum + outcome.tokens, 0);
  const cost = outcomes.reduce((sum, outcome) => sum + outcome.cost_usd, 0);
  const averageLatency = outcomes.length ? Math.round(outcomes.reduce((sum, outcome) => sum + outcome.latency_ms, 0) / outcomes.length) : 0;
  const errorSteps = outcomes.reduce((sum, outcome) => sum + outcome.errorSteps, 0);

  console.log('-'.repeat(96));
  console.log(`${cases.length} cases: ${passed} passed, ${cases.length - passed} failed`);
  console.log(`tool calls ${toolCalls} | tool errors handled ${errorSteps} | tokens ${tokens} | cost $${cost.toFixed(6)} | avg latency ${averageLatency} ms | planner ${plannerLabel}`);

  const failures = outcomes.filter((outcome) => !outcome.passed);
  if (failures.length > 0) {
    console.log('');
    console.log('Failing cases:');
    for (const failure of failures) {
      console.log(`  ${failure.id}: ${failure.failures.join('; ') || 'unknown'}`);
      console.log(`    question: ${failure.question}`);
      console.log(`    answer:   ${failure.answer.replace(/\n/g, ' ')}`);
    }
  }

  writeFileSync(
    fileURLToPath(new URL('./last-run.json', import.meta.url)),
    `${JSON.stringify({ at: startedAt.toISOString(), planner: planner.name, passed, total: cases.length, toolCalls, tokens, cost_usd: cost, outcomes }, null, 2)}\n`,
  );

  process.exitCode = failures.length > 0 ? 1 : 0;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
