/**
 * A scripted stand-in for a model, used to exercise the *model* path without a
 * key: it answers the same /chat/completions request shape `src/llm.ts` sends,
 * with real `tool_calls` in the response shape a model returns.
 *
 * It is deliberately capable of misbehaving: on request it emits arguments that
 * are not valid JSON, a call to a tool that does not exist, and a call whose
 * arguments fail schema validation. Those three are how the loop's error
 * handling gets tested.
 */

const CURRENCY_CODES = ['EGP', 'USD', 'EUR', 'GBP', 'JPY', 'SAR', 'AED', 'INR', 'TRY', 'CAD', 'AUD', 'CHF', 'CNY'];

interface Observation {
  name: string;
  args: any;
  ok: boolean;
  error?: string;
  data: any;
  settled?: boolean;
}

interface Planned {
  message: { role: 'assistant'; content: string | null; tool_calls?: any[] };
  promptTokens: number;
  completionTokens: number;
}

function lastUserText(messages: any[]): string {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i].role === 'user') return String(messages[i].content ?? '');
  }
  return '';
}

function observations(messages: any[]): Observation[] {
  let start = -1;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i].role === 'user') {
      start = i;
      break;
    }
  }
  const out: Observation[] = [];
  const byCallId = new Map<string, Observation>();

  for (const message of messages.slice(start + 1)) {
    if (message.role === 'assistant' && Array.isArray(message.tool_calls)) {
      for (const call of message.tool_calls) {
        let args: any = {};
        let parseFailed = false;
        try {
          args = JSON.parse(call.function.arguments || '{}');
        } catch {
          parseFailed = true;
          args = { __unparseable: String(call.function.arguments) };
        }
        const record: Observation = {
          name: call.function.name,
          args,
          ok: false,
          error: parseFailed ? 'arguments were not valid JSON' : undefined,
          data: null,
          settled: false,
        };
        out.push(record);
        byCallId.set(call.id, record);
      }
    } else if (message.role === 'tool') {
      const record = byCallId.get(message.tool_call_id);
      if (!record) continue;
      let parsed: any = null;
      try {
        parsed = JSON.parse(String(message.content ?? ''));
      } catch {
        parsed = null;
      }
      record.ok = Boolean(parsed?.ok);
      record.error = parsed?.ok ? undefined : parsed?.error;
      record.data = parsed?.result ?? null;
      record.settled = true;
    }
  }
  return out;
}

function toolCall(name: string, args: unknown): Planned {
  return {
    message: {
      role: 'assistant',
      content: null,
      tool_calls: [
        {
          id: `call_${name}_${Math.random().toString(36).slice(2, 8)}`,
          type: 'function',
          function: { name, arguments: typeof args === 'string' ? args : JSON.stringify(args) },
        },
      ],
    },
    promptTokens: 640,
    completionTokens: 38,
  };
}

function final(content: string): Planned {
  return { message: { role: 'assistant', content }, promptTokens: 880, completionTokens: 64 };
}

function extractCities(text: string): string[] {
  const destination = text.match(/\b(?:flying|going|travell?ing|heading|moving|driving)\s+to\s+([A-Z][\p{L}'-]+)/u);
  if (destination) return [destination[1]];
  const found: string[] = [];
  for (const match of text.matchAll(/\b(?:in|to|at)\s+([A-Z][\p{L}'-]+)/gu)) found.push(match[1]);
  for (const match of text.matchAll(/\band\s+([A-Z][\p{L}'-]+)/gu)) found.push(match[1]);
  return [...new Set(found.filter((value) => !CURRENCY_CODES.includes(value.toUpperCase())))];
}

function extractMoney(text: string): { amount: number; from: string; to: string } | null {
  const upper = text.toUpperCase();
  const codes = [...upper.matchAll(/\b([A-Z]{3})\b/g)].map((match) => match[1]).filter((code) => CURRENCY_CODES.includes(code));
  if (codes.length < 2) return null;
  const amountMatch = upper.match(/(\d[\d,]*(?:\.\d+)?)\s*([A-Z]{3})/);
  const from = amountMatch && CURRENCY_CODES.includes(amountMatch[2]) ? amountMatch[2] : codes[0];
  return {
    amount: amountMatch ? Number(amountMatch[1].replace(/,/g, '')) : 1,
    from,
    to: codes.find((code) => code !== from) ?? codes[1],
  };
}

function extractDays(text: string): number {
  if (/\btoday\b/i.test(text)) return 1;
  if (/\btomorrow\b/i.test(text)) return 2;
  const numeric = text.match(/\bnext\s+(\d+)\s+days?\b/i);
  if (numeric) return Math.min(7, Number(numeric[1]));
  return 3;
}

function pickPlace(data: any, query: string, text: string): { place?: any; ambiguous?: string } {
  const all: any[] = data?.candidates ?? [];
  const exact = all.filter((candidate) => String(candidate.name ?? '').toLowerCase() === String(query ?? '').toLowerCase());
  const pool = (exact.length > 0 ? exact : all).sort((a, b) => (b.population ?? 0) - (a.population ?? 0));
  if (pool.length === 0) return {};
  const second = pool[1];
  const namedCountry = pool.some((candidate) => text.toLowerCase().includes(String(candidate.country ?? '').toLowerCase()));
  const prominent = !second || (second.population ?? 0) === 0 || (pool[0].population ?? 0) >= 5 * (second.population ?? 0);
  if (pool.length > 1 && !prominent && !namedCountry) {
    return { ambiguous: pool.slice(0, 3).map((candidate) => `${candidate.name}, ${candidate.country}`).join(' / ') };
  }
  return { place: pool[0] };
}

function plan(user: string, observed: Observation[]): Planned {
  const byName = (name: string) => observed.filter((observation) => observation.name === name);
  const wantsWeather = /\b(weather|forecast|rain|umbrella|temperature)\b/i.test(user);
  const wantsMoney = Boolean(extractMoney(user)) || /\b(convert|exchange)\b/i.test(user);
  const wantsCountry = /\b(capital|country facts|language|timezone)\b/i.test(user);
  const wantsBooking = /\b(book|buy|reserve|order|flight)\b/i.test(user);

  // --- deliberate faults, once each ---
  if (/MALFORMED_ARGS/.test(user) && byName('geocode_city').length === 0) {
    return toolCall('geocode_city', '{"name": "Berlin"'); // truncated JSON on purpose
  }
  if (/UNKNOWN_TOOL/.test(user) && byName('get_flight_price').length === 0) {
    return toolCall('get_flight_price', { to: 'Rome' }); // no such tool
  }
  if (/BAD_ARGS/.test(user) && byName('convert_currency').length === 0) {
    return toolCall('convert_currency', { amount: 'two thousand', from: 'EGP', to: 'EUR' }); // fails schema validation
  }

  if (wantsBooking && observed.length === 0 && !wantsWeather && !wantsMoney && !wantsCountry) {
    return final("I can't book, buy or reserve anything - I only look things up. I can check a forecast, convert a currency, or pull country facts.");
  }

  if (wantsWeather) {
    const cities = extractCities(user);
    if (cities.length === 0) return final('Which city should I check the weather for?');
    for (const city of cities) {
      const geo = byName('geocode_city').find((observation) => String(observation.args.name ?? '').toLowerCase() === city.toLowerCase());
      if (!geo) return toolCall('geocode_city', { name: city });
      if (!geo.ok) return final(`I could not find "${city}" in the geocoding data.`);
      if (!geo.data?.found) return final(`I could not find a place called "${city}" in the geocoding data. Check the spelling, or add the country.`);
      const { place, ambiguous } = pickPlace(geo.data, city, user);
      if (ambiguous) return final(`There is more than one match: ${ambiguous}. Which one do you mean?`);
      const forecast = byName('get_forecast').find((observation) => observation.args.latitude === place.latitude);
      if (!forecast) return toolCall('get_forecast', { latitude: place.latitude, longitude: place.longitude, days: extractDays(user) });
    }
  }

  if (wantsMoney) {
    const conversions = byName('convert_currency');
    const money = extractMoney(user);
    if (money && conversions.length === 0) return toolCall('convert_currency', money);
    if (money && conversions.length === 1 && !conversions[0].ok) {
      // The model sees its own bad call come back as an error and corrects it.
      return toolCall('convert_currency', { amount: 2000, from: money.from, to: money.to });
    }
  }

  if (wantsCountry && byName('country_facts').length === 0) {
    const country = user.match(/\b(?:of|about)\s+([A-Z][\p{L}'-]+)/u)?.[1] ?? 'Japan';
    return toolCall('country_facts', { country });
  }

  // --- compose the answer from what the tools actually returned ---
  const parts: string[] = [];
  for (const geo of byName('geocode_city')) {
    const place = geo.data?.candidates?.[0];
    const forecast = byName('get_forecast').find((observation) => observation.args.latitude === place?.latitude);
    if (!place || !forecast?.ok) continue;
    const days = (forecast.data?.days ?? []).map((day: any) => `${day.date}: ${Math.round(day.min_c)}-${Math.round(day.max_c)}C, ${day.precipitation_probability_max}% rain`).join('; ');
    parts.push(`${place.name}, ${place.country}: ${days}. Source: open-meteo.com.`);
  }
  const conversion = byName('convert_currency').find((observation) => observation.ok);
  if (conversion?.data) parts.push(`${conversion.data.amount} ${conversion.data.from} = ${conversion.data.converted} ${conversion.data.to} at ${conversion.data.rate}. Source: open.er-api.com.`);
  const facts = byName('country_facts').find((observation) => observation.ok);
  if (facts?.data?.found) parts.push(`${facts.data.name}: capital ${facts.data.capital}. Source: api.worldbank.org.`);
  const failures = observed.filter((observation) => !observation.ok);
  if (failures.length > 0) parts.push(`I could not verify ${failures.map((failure) => failure.name).join(', ')}: ${failures.map((failure) => failure.error).join('; ')}.`);

  if (parts.length === 0) return final('I could not find what that question needed.');
  return final(parts.join(' '));
}

export function installFakeModel(): { restore: () => void; requests: () => number } {
  const original = globalThis.fetch;
  let requests = 0;

  globalThis.fetch = (async (input: any, init?: any) => {
    const url = typeof input === 'string' ? input : String(input?.url ?? '');
    if (!url.endsWith('/chat/completions')) return original(input, init);
    requests += 1;
    const body = JSON.parse(String(init?.body ?? '{}'));
    const planned = plan(lastUserText(body.messages ?? []), observations(body.messages ?? []));
    const payload = {
      id: 'chatcmpl-stub',
      object: 'chat.completion',
      model: 'stub-model',
      choices: [{ index: 0, message: planned.message, finish_reason: planned.message.tool_calls ? 'tool_calls' : 'stop' }],
      usage: {
        prompt_tokens: planned.promptTokens,
        completion_tokens: planned.completionTokens,
        total_tokens: planned.promptTokens + planned.completionTokens,
      },
    };
    return new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;

  return { restore: () => { globalThis.fetch = original; }, requests: () => requests };
}
