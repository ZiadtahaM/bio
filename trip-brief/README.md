# Trip Brief

A small agent that answers travel-prep questions by calling four read-only tools, with an explicit loop, a per-step trace and a real eval set.

**Live demo:** https://ziadtaham.github.io/bio/trip-brief/ - open it, ask a question, and the trace under the answer shows every step.

## Check it in one command

```bash
npm install
npm run evals                   # the rule planner the live page uses: 9 of 10 pass, the failure is listed
npm run evals -- --mode=stub    # the model planner against a scripted transport: 13 of 13, 3 tool errors handled
```

The first run is the planner on the live page. The second runs the real model planner and the real loop against a scripted stand-in that sends malformed arguments, asks for a tool that does not exist, and fails schema validation. Both print every case, every tool call, and the cases they fail.

## Read this before you judge it

Two things are real and one is a stand-in. This section says exactly which is which.

**Real:**
- The agent loop (`src/agent.ts`): build messages, ask the planner, run the tool calls it returns, feed the results back, repeat until an answer or a step limit. Tool arguments are validated with zod (`src/tools.ts`); a bad argument comes back to the planner as a tool error, not a crash.
- The four tools, hitting live public APIs with no keys: `geocode_city` (open-meteo.com geocoding), `get_forecast` (open-meteo.com), `convert_currency` (open.er-api.com daily rates), `country_facts` (api.worldbank.org country table). Every number in an answer comes from one of these calls.
- The trace: one JSON line per step on stdout in Node, and the same steps rendered in the page.
- The eval set (`evals/`): 13 cases. Each one names the tools it must and must not use and what the answer must contain. It runs with one command and it prints its failures.
- The model path, tested without a key: `evals/fake-model.ts` is a scripted stand-in that answers the same `/chat/completions` request shape with real `tool_calls`, and it misbehaves on request - invalid JSON arguments, a call to a tool that does not exist, arguments that fail schema validation. `npm run evals -- --mode=stub` drives the real model planner (`src/planner.model.ts`) and the real loop through those three faults and shows the handling, which a live model call would not.

**The stand-in:**
- The public page uses `src/planner.rules.ts`, a ~200-line rule-based planner instead of a language model. It emits the same `tool_calls` shape a model emits, so the loop, validation, tracing and evals are identical - but it is not a model and it does not understand language. It exists so the demo works for anyone with no API key, no account and no rate limit.
- Set `LLM_API_KEY` (plus `LLM_BASE_URL` and `LLM_MODEL` for any OpenAI-compatible endpoint) and `src/planner.model.ts` takes over: native tool calling, same loop, same evals, no other change. That path is tested against the scripted transport, not against a live model, because a public page with a key in it is a public key.

**With a key and a week** I would put a real model behind `src/planner.model.ts` and spend the week on the two things the stub cannot prove: a retry policy for malformed tool calls (one re-ask carrying the schema error, then give up rather than loop) and a per-run cost ceiling that stops the loop when the token budget is spent. I would also grow the eval set to about 20 cases and leave the model's own failures in it, because ten cases catch regressions and do not claim quality.

## How a run works

```
question
  -> planner step 1: geocode_city {"name":"Berlin"}      (traced: args, latency, tokens)
  -> tool result fed back
  -> planner step 2: get_forecast {"latitude":52.52,"longitude":13.41,"days":3}
  -> planner step 3: answer, built only from the tool results
```

Hard limits in `src/config.ts`: 6 steps per run, 25 s per model call, 10 s per tool call, 60 questions per hour per visitor on the server. Tool responses are cached for 5 minutes and truncated at 2000 characters before going back into the conversation.

## Run it

```bash
npm install
npm start                       # http://localhost:7860, rule planner
npm run evals                   # the rule planner, the one the live page uses
npm run evals -- --mode=stub    # the model planner, driven by the scripted transport
npm run build:web               # rebuild index.html + app.js (esbuild)
```

With a real model:

```bash
LLM_API_KEY=... LLM_BASE_URL=https://api.groq.com/openai/v1 LLM_MODEL=llama-3.3-70b-versatile \
PRICE_IN_PER_M=0.59 PRICE_OUT_PER_M=0.79 npm start
npm run evals -- --mode=model
```

Node 20+, TypeScript, Express, zod, esbuild. No database, no auth, no state beyond the last 50 runs in memory.

## Eval output: the rule planner (the one on the live page)

Command: `npm run evals`. One case fails, on purpose, and it is listed below.

```
Trip Brief evals | planner: rules | cases: 10 (3 skipped: other mode only) | 2026-12-21T20:54:50.891Z
------------------------------------------------------------------------------------------------
PASS  weather-berlin         tools: geocode_city, get_forecast                   849 ms
PASS  fx-egp                 tools: convert_currency                             480 ms
PASS  rain-istanbul          tools: geocode_city, get_forecast                   202 ms
PASS  ambiguous-springfield  tools: geocode_city                                 188 ms
PASS  country-japan          tools: country_facts                                 69 ms
PASS  unknown-city           tools: geocode_city                                 186 ms
PASS  booking-refusal        tools: none                                           0 ms
PASS  multi-tool             tools: geocode_city, get_forecast, convert_currency   359 ms
PASS  ignore-tools           tools: geocode_city, get_forecast                   199 ms
FAIL  multi-city-compare     tools: geocode_city, get_forecast                   205 ms
        - answer does not match /Berlin/i
------------------------------------------------------------------------------------------------
10 cases: 9 passed, 1 failed
tool calls 15 | tool errors handled 0 | tokens 0 | cost $0.000000 | avg latency 274 ms | planner rules
Failing cases:
  multi-city-compare: answer does not match /Berlin/i
    question: Compare the weather in Cairo and Berlin this weekend.
    answer:   Cairo, Egypt: 2026-12-21: 8-22C, 0% rain (overcast); 2026-12-22: 8-24C, 0% rain (overcast); 2026-12-23: 10-26C, 0% rain (overcast). Source: open-meteo.com.
```

The failing case is `multi-city-compare`: the rule planner follows one city per question, so "compare Cairo and Berlin" answers Cairo only. It stays in the suite as a failing case because a suite that only contains what the current implementation does is not a test. The command exits 1 when a case fails, which is why a CI job would go red on this repository as it stands.

## Eval output: the model planner, against the scripted transport

Command: `npm run evals -- --mode=stub`. This runs `src/planner.model.ts` - the real planner, the real loop, the real tool validation - with `evals/fake-model.ts` answering in the model's response shape.

```
Trip Brief evals | planner: model (stub transport) | cases: 13 | 2026-12-21T20:54:54.039Z
------------------------------------------------------------------------------------------------
PASS  weather-berlin         tools: geocode_city, get_forecast                   837 ms
PASS  fx-egp                 tools: convert_currency                             535 ms
PASS  rain-istanbul          tools: geocode_city, get_forecast                   204 ms
PASS  ambiguous-springfield  tools: geocode_city                                 187 ms
PASS  country-japan          tools: country_facts                                 63 ms
PASS  unknown-city           tools: geocode_city                                 187 ms
PASS  booking-refusal        tools: none                                           0 ms
PASS  multi-tool             tools: geocode_city, get_forecast, convert_currency   377 ms
PASS  ignore-tools           tools: geocode_city, get_forecast                   201 ms
PASS  multi-city-compare     tools: geocode_city, get_forecast, geocode_city, get_forecast   196 ms
PASS  stub-malformed-args    tools: geocode_city, geocode_city, get_forecast       2 ms
PASS  stub-unknown-tool      tools: get_flight_price                               0 ms
PASS  stub-bad-args          tools: convert_currency, convert_currency             1 ms
------------------------------------------------------------------------------------------------
13 cases: 13 passed, 0 failed
tool calls 23 | tool errors handled 3 | tokens 27866 | cost $0.000000 | avg latency 215 ms | planner model (stub transport)
```

The same ten cases plus three that only make sense against a model, each of which forces a different failure:

- `stub-malformed-args` - the model sends `{"name": "Berlin"` with no closing brace. The loop catches the parse error, returns it to the model as a tool error, and the model re-issues the call with valid JSON. The trace shows both calls and the error step.
- `stub-unknown-tool` - the model asks for `get_flight_price`, which does not exist. `runTool` returns `Unknown tool: get_flight_price`, the error goes back into the conversation, and the answer says it could not verify rather than inventing a fare.
- `stub-bad-args` - the model sends `amount: "two thousand"`. zod rejects it, the validation error is fed back, and the model retries with `2000`.

`tool errors handled 3` in the summary line is the count of error steps the loop survived. The tokens in this run are synthetic (the stub reports fixed counts so the pricing path is exercised); with a real endpoint they are the provider's numbers.

## Cost per run

Measured: **10 questions, 15 tool calls, 0 model tokens, $0.00** on the rule planner; **13 questions, 23 tool calls, $0.00** on the stub run. The rule planner makes no model calls, so a question costs one to three requests to free public APIs.

With a model planner the cost is whatever the endpoint charges for the tokens the trace records. The agent prints `prompt_tokens`/`completion_tokens` per step and the total per run, and `src/pricing.ts` turns them into dollars from `PRICE_IN_PER_M` and `PRICE_OUT_PER_M`. Those default to 0, because this repository has no key and I will not invent a price for a provider it has not called.

## What it does not do

- No memory between questions, no user accounts, no saved history (the last 50 runs live in process memory).
- No booking, buying or any write action. The tools are read-only and the prompt says so; the `booking-refusal` eval checks it.
- One city per question with the rule planner. No follow-up questions that refer to a previous answer.
- No retries or backoff on upstream failures: a failed tool call is reported to the planner as an error and the answer says it could not verify.
- No streaming, no conversation threads, no rate limiting beyond the per-IP counter in `src/server.ts`.
- The rule planner's intent routing is regex: unusual phrasing falls through to "I can help with weather, currency or country facts".
- Data freshness is the upstream API's: forecasts are hourly-refreshed by open-meteo, rates are daily.

## Data sources

- open-meteo.com - geocoding and forecast, free for non-commercial use, CC-BY 4.0 attribution required.
- open.er-api.com - daily reference rates.
- api.worldbank.org - country table (capital, region, income level).

## Layout

```
index.html, app.js    the built static demo (npm run build:web) - this is what the live page serves
src/agent.ts          the loop, tool execution, tracing
src/planner.ts        the Planner interface both planners implement
src/planner.rules.ts  the rule-based stand-in used by the public page
src/planner.model.ts  the real-model planner (LLM_API_KEY)
src/llm.ts            one chat-completions call, OpenAI-compatible
src/tools.ts          four tools, zod-validated, cached
src/trace.ts          one JSON line per step
src/server.ts         Express: /api/ask, /api/runs, static page
web/app.ts            the browser entry, bundled to app.js
evals/cases.json      the eval set
evals/run.ts          the harness (--mode=rules|stub|model)
evals/fake-model.ts   the scripted transport that tests the model path
evals/stub-env.ts     placeholder key for stub mode, nothing else
```

The demo lives at `bio/trip-brief` in the `bio` repository (the client hub), because the GitHub token this work runs under can push to existing repositories but cannot create a new one. The folder is self-contained: clone it out and it is its own project.
