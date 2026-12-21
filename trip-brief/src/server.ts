import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { answer } from './agent.js';
import { config } from './config.js';
import { createModelPlanner } from './planner.model.js';
import { rulePlanner } from './planner.rules.js';
import type { Planner } from './planner.js';
import type { RunResult } from './types.js';

const here = path.dirname(fileURLToPath(import.meta.url));
// `npm run build:web` writes index.html and app.js to the project root; that is
// also exactly what GitHub Pages serves, so there is one build, not two.
const rootDir = path.resolve(here, '..');

const planner: Planner = config.apiKey ? createModelPlanner() : rulePlanner;

const app = express();
app.use(express.json({ limit: '16kb' }));

app.get('/', (_req, res) => res.sendFile(path.join(rootDir, 'index.html')));
app.get('/app.js', (_req, res) => res.sendFile(path.join(rootDir, 'app.js')));

const recentRuns = new Map<string, RunResult>();
const MAX_KEPT_RUNS = 50;

/** Tiny in-memory limiter so a public URL cannot burn a whole daily quota. */
const windows = new Map<string, { count: number; resetAt: number }>();
function limited(ip: string): boolean {
  const now = Date.now();
  const window = windows.get(ip);
  if (!window || window.resetAt < now) {
    windows.set(ip, { count: 1, resetAt: now + 60 * 60 * 1000 });
    return false;
  }
  window.count += 1;
  return window.count > config.maxQuestionsPerHour;
}

app.get('/healthz', (_req, res) => {
  res.json({ ok: true, planner: planner.name, model: planner.usesModel ? config.model : null, key_configured: Boolean(config.apiKey) });
});

app.get('/api/config', (_req, res) => {
  res.json({
    planner: planner.name,
    uses_model: planner.usesModel,
    model: planner.usesModel ? config.model : null,
    max_steps: config.maxSteps,
    questions_per_hour: config.maxQuestionsPerHour,
    tools: ['geocode_city', 'get_forecast', 'convert_currency', 'country_facts'],
  });
});

app.post('/api/ask', async (req, res) => {
  const question = typeof req.body?.question === 'string' ? req.body.question.trim() : '';
  if (question.length < 3 || question.length > 400) {
    res.status(400).json({ error: 'question must be 3 to 400 characters' });
    return;
  }
  if (limited(req.ip ?? 'unknown')) {
    res.status(429).json({ error: `rate limit: ${config.maxQuestionsPerHour} questions per hour per visitor` });
    return;
  }

  try {
    const run = await answer(question, planner);
    recentRuns.set(run.id, run);
    if (recentRuns.size > MAX_KEPT_RUNS) {
      const oldest = recentRuns.keys().next().value;
      if (oldest) recentRuns.delete(oldest);
    }
    res.json(run);
  } catch (error) {
    console.error(JSON.stringify({ ts: new Date().toISOString(), kind: 'error', message: (error as Error).message }));
    res.status(500).json({ error: 'the agent failed to answer, see server logs' });
  }
});

app.get('/api/runs/:id', (req, res) => {
  const run = recentRuns.get(req.params.id);
  if (!run) {
    res.status(404).json({ error: 'run not found (the last 50 runs are kept in memory)' });
    return;
  }
  res.json(run);
});

app.get('/api/runs', (_req, res) => {
  res.json(
    [...recentRuns.values()].reverse().map((run) => ({
      id: run.id,
      question: run.question,
      tools: run.steps.filter((step) => step.kind === 'tool').map((step) => step.label),
      cost_usd: run.cost_usd,
      latency_ms: run.latency_ms,
      created_at: run.created_at,
    })),
  );
});

app.listen(config.port, config.host, () => {
  console.log(
    JSON.stringify({
      ts: new Date().toISOString(),
      kind: 'startup',
      port: config.port,
      planner: planner.name,
      model: planner.usesModel ? config.model : null,
      key_configured: Boolean(config.apiKey),
    }),
  );
});
