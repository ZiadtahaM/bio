import { answer } from '../src/agent.js';
import { rulePlanner } from '../src/planner.rules.js';
import type { RunResult } from '../src/types.js';

const EXAMPLES = [
  'What is the weather in Berlin for the next 3 days?',
  'How much is 2000 EGP in EUR?',
  'I am in Alexandria flying to Istanbul tomorrow. Will it rain there?',
  'What is the weather in Springfield this week?',
  'What is the capital of Japan?',
  'What is the weather in Zzyzxville today?',
  'Book me a flight to Rome tomorrow.',
];

const out = document.getElementById('out') as HTMLDivElement;
const input = document.getElementById('q') as HTMLInputElement;
const form = document.getElementById('ask') as HTMLFormElement;
const button = document.getElementById('go') as HTMLButtonElement;

const examplesBox = document.getElementById('examples') as HTMLDivElement;
for (const text of EXAMPLES) {
  const chip = document.createElement('button');
  chip.type = 'button';
  chip.className = 'chip';
  chip.textContent = text;
  chip.onclick = () => {
    input.value = text;
    form.requestSubmit();
  };
  examplesBox.appendChild(chip);
}

function escapeHtml(value: string): string {
  return String(value).replace(/[&<>"]/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[character] ?? character);
}

function renderRun(run: RunResult): void {
  const toolSteps = run.steps.filter((step) => step.kind === 'tool');
  const rows = run.steps
    .map((step) => {
      const label = step.kind === 'tool' ? `<span class="tool">${escapeHtml(step.label)}</span>` : `<span>${escapeHtml(step.label)}</span>`;
      const args = step.args ? ` <code>${escapeHtml(JSON.stringify(step.args))}</code>` : '';
      const error = step.error ? ` <span class="err">${escapeHtml(step.error)}</span>` : '';
      const tokens = step.prompt_tokens != null ? `${step.prompt_tokens}/${step.completion_tokens}` : '-';
      return `<tr>
        <td class="num mono">${step.n}</td>
        <td>${step.kind === 'tool' ? 'tool' : 'plan'}</td>
        <td>${label}${args}${error}</td>
        <td class="num mono">${step.latency_ms} ms</td>
        <td class="num mono">${tokens}</td>
      </tr>`;
    })
    .join('');

  const previews = toolSteps
    .map((step) => `<details><summary>result of ${escapeHtml(step.label)}</summary><pre>${escapeHtml(step.result_preview ?? '')}</pre></details>`)
    .join('');

  out.innerHTML = `
    <div class="card">
      <h2>Answer</h2>
      <div class="answer">${escapeHtml(run.answer)}</div>
    </div>
    <div class="card">
      <h2>Trace - ${run.steps.length} steps, ${toolSteps.length} tool call${toolSteps.length === 1 ? '' : 's'}</h2>
      <table>
        <thead><tr><th>#</th><th>kind</th><th>what</th><th class="num">latency</th><th class="num">tokens in/out</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
      ${previews}
    </div>
    <div class="card">
      <div class="meta">
        <span>tokens <b>${run.usage.total_tokens}</b></span>
        <span>cost <b>$${run.cost_usd.toFixed(6)}</b></span>
        <span>total <b>${run.latency_ms} ms</b></span>
        <span>run <b class="mono">${escapeHtml(run.id)}</b></span>
      </div>
    </div>`;
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const question = input.value.trim();
  if (question.length < 3) return;
  button.disabled = true;
  button.textContent = 'Working...';
  out.innerHTML = '<div class="card muted">Running the agent loop...</div>';
  try {
    const run = await answer(question, rulePlanner);
    renderRun(run);
  } catch (error) {
    out.innerHTML = `<div class="card err">${escapeHtml((error as Error).message)}</div>`;
  } finally {
    button.disabled = false;
    button.textContent = 'Ask';
  }
});
