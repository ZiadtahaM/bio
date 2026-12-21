import type { Planner, PlannerReply } from './planner.js';
import type { ChatMessage, ToolCall } from './types.js';

/**
 * Rule planner: a small, explicit intent router. It emits the same native
 * tool_calls shape a model would, so the agent loop, validation, tracing and
 * evals run unchanged. No key, no account, no rate limit - that is why the
 * public page can use it. Swap in the model planner (LLM_API_KEY) and the loop
 * is identical.
 *
 * It is not a language model. It handles the shapes this demo is built for and
 * says so plainly when it does not understand.
 */

const CURRENCY_CODES = [
  'EGP', 'USD', 'EUR', 'GBP', 'JPY', 'SAR', 'AED', 'INR', 'TRY', 'KWD', 'QAR', 'BHD', 'OMR', 'JOD', 'CAD', 'AUD', 'CHF', 'CNY', 'SEK', 'NOK', 'DKK', 'PLN', 'MAD', 'TND', 'DZD', 'LBP', 'IQD', 'PKR', 'BDT', 'PHP', 'SGD', 'HKD', 'KRW', 'BRL', 'MXN', 'ZAR', 'NGN', 'KES',
];

const WEATHER_WORDS = /\b(weather|forecast|rain|raining|snow|temperature|how (hot|cold)|humidity|windy|umbrella)\b/i;
const MONEY_WORDS = /\b(convert|exchange rate|exchange|how much is|worth|currency conversion)\b/i;
const COUNTRY_WORDS = /\b(capital|language|currencies? of|time ?zone|country facts|tell me about)\b/i;
const BOOKING_WORDS = /\b(book|buy|reserve|order|purchase|flight|hotel|ticket|pay for)\b/i;

const NUMBER_WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7 };

type Task = 'weather' | 'money' | 'country';

interface ToolObservation {
  name: string;
  ok: boolean;
  data: any;
}

function textOf(message: ChatMessage): string {
  return typeof (message as { content?: unknown }).content === 'string' ? (message as { content: string }).content : '';
}

function lastUserText(messages: ChatMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i].role === 'user') return textOf(messages[i]);
  }
  return '';
}

/** Tool results that belong to the current user turn. */
function observationsSinceLastUser(messages: ChatMessage[]): ToolObservation[] {
  const out: ToolObservation[] = [];
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (message.role === 'user') break;
    if (message.role !== 'tool') continue;
    try {
      const parsed = JSON.parse(textOf(message));
      out.unshift({ name: message.name ?? 'unknown', ok: Boolean(parsed?.ok), data: parsed?.result ?? parsed?.error });
    } catch {
      out.unshift({ name: message.name ?? 'unknown', ok: false, data: null });
    }
  }
  return out;
}

const TRAVEL_TO = /\b(?:flying|going|travell?ing|heading|moving|driving|sailing)\s+to\s+([A-Z][\p{L}'-]+(?:\s+[A-Z][\p{L}'-]+)*)/u;

function cleanPlace(value: string): string {
  return value.replace(/\s+(today|tomorrow|tonight|this week|next week|now)$/i, '').trim();
}

function extractCity(text: string): string | null {
  const travel = text.match(TRAVEL_TO);
  if (travel) return cleanPlace(travel[1]);

  const matches = [...text.matchAll(/\b(?:in|to|at|for)\s+([A-Z][\p{L}'-]+(?:\s+[A-Z][\p{L}'-]+)*)/gu)]
    .map((match) => cleanPlace(match[1]))
    .filter((value) => !CURRENCY_CODES.includes(value.toUpperCase()))
    .filter((value) => !/^(today|tomorrow|tonight|this|next|the)$/i.test(value));
  if (matches.length > 0) return matches[0];

  const capitalized = text.match(/\b([A-Z][\p{L}'-]{2,})\b/gu);
  if (capitalized) return capitalized[0];
  return null;
}

function extractDays(text: string): number {
  const numeric = text.match(/\bnext\s+(\d+)\s+days?\b/i);
  if (numeric) return Math.min(7, Math.max(1, Number(numeric[1])));
  const word = text.match(/\bnext\s+(one|two|three|four|five|six|seven)\s+days?\b/i);
  if (word) return NUMBER_WORDS[word[1].toLowerCase()] ?? 3;
  if (/\btoday\b/i.test(text)) return 1;
  if (/\btomorrow\b/i.test(text)) return 2;
  if (/\b(this week|next week|week)\b/i.test(text)) return 7;
  return 3;
}

function extractMoney(text: string): { amount: number; from: string; to: string } | null {
  const upper = text.toUpperCase();
  const amountMatch = upper.match(/(\d[\d,]*(?:\.\d+)?)\s*([A-Z]{3})/);
  const codes = [...upper.matchAll(/\b([A-Z]{3})\b/g)].map((m) => m[1]).filter((code) => CURRENCY_CODES.includes(code));
  if (codes.length < 2) return null;
  const amount = amountMatch ? Number(amountMatch[1].replace(/,/g, '')) : 1;
  const from = amountMatch && CURRENCY_CODES.includes(amountMatch[2]) ? amountMatch[2] : codes[0];
  const to = codes.find((code) => code !== from) ?? codes[1];
  return { amount, from, to };
}

function extractCountry(text: string): string | null {
  const patterns = [
    /\bcapital of\s+([A-Z][\p{L}'-]+(?:\s+[A-Z][\p{L}'-]+)*)/u,
    /\bfacts about\s+([A-Z][\p{L}'-]+(?:\s+[A-Z][\p{L}'-]+)*)/u,
    /\b(?:currenc(?:y|ies)|language|time ?zone)s? (?:of|in)\s+([A-Z][\p{L}'-]+(?:\s+[A-Z][\p{L}'-]+)*)/u,
    /\b(?:tell me about|about)\s+([A-Z][\p{L}'-]+(?:\s+[A-Z][\p{L}'-]+)*)/u,
  ];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match) return match[1].trim();
  }
  return null;
}

function tasksFor(text: string): Task[] {
  const tasks: Task[] = [];
  if (WEATHER_WORDS.test(text)) tasks.push('weather');
  if (MONEY_WORDS.test(text) || extractMoney(text)) tasks.push('money');
  if (COUNTRY_WORDS.test(text)) tasks.push('country');
  return tasks;
}

function call(name: string, args: Record<string, unknown>): ToolCall {
  return { id: `call_${name}_${Math.random().toString(36).slice(2, 8)}`, type: 'function', function: { name, arguments: JSON.stringify(args) } };
}

function reply(toolCalls: ToolCall[], label: string, content: string | null = null): PlannerReply {
  return { content, toolCalls, label, usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 }, latencyMs: 0 };
}

function formatDay(day: any): string {
  return `${day.date}: ${Math.round(day.min_c)}-${Math.round(day.max_c)}C, ${day.precipitation_probability_max ?? '?'}% rain (${day.conditions})`;
}

function weatherAnswer(geo: any, forecast: any): string {
  const place = geo?.candidates?.[0];
  const where = [place?.name, place?.country].filter(Boolean).join(', ');
  const days = (forecast?.days ?? []).map(formatDay).join('; ');
  return `${where}: ${days}. Source: open-meteo.com.`;
}

function moneyAnswer(conversion: any): string {
  if (!conversion || conversion.ok === false) return 'I could not get a rate for that pair from the rate table.';
  const date = conversion.rate_date ? ` (rates dated ${conversion.rate_date})` : '';
  return `${conversion.amount} ${conversion.from} = ${conversion.converted} ${conversion.to} at a rate of ${conversion.rate}${date}. Source: open.er-api.com.`;
}

function countryAnswer(facts: any): string {
  if (!facts?.found) return 'I could not find that country in the World Bank country table.';
  return [
    `${facts.name} (${facts.iso3}): capital ${facts.capital ?? 'not listed'};`,
    `region ${facts.region ?? 'not listed'};`,
    `income level ${facts.income_level ?? 'not listed'}.`,
    'Source: api.worldbank.org.',
  ].join(' ');
}

export const rulePlanner: Planner = {
  name: 'rules',
  usesModel: false,
  async plan(messages) {
    const text = lastUserText(messages);
    const observations = observationsSinceLastUser(messages);
    const find = (name: string) => observations.find((observation) => observation.name === name);
    const tasks = tasksFor(text);

    if (tasks.length === 0) {
      if (BOOKING_WORDS.test(text)) {
        return reply(
          [],
          'refused: out of scope',
          "I can't book, buy, reserve or change anything - I only look things up. I can check a forecast, convert a currency, or pull country facts.",
        );
      }
      return reply(
        [],
        'answered: no matching intent',
        'I can check a weather forecast for a city, convert between currencies, or give country facts. Try "Weather in Berlin for the next 3 days" or "How much is 2000 EGP in EUR?".',
      );
    }

    // Weather: geocode, then forecast.
    if (tasks.includes('weather')) {
      const geocode = find('geocode_city');
      if (!geocode) {
        const city = extractCity(text);
        if (!city) return reply([], 'asked for a city', 'Which city should I check the weather for?');
        return reply([call('geocode_city', { name: city })], `weather -> geocode_city(${city})`);
      }
      const data = geocode.data;
      if (!data?.found) {
        return reply(
          [],
          'answered: place not found',
          `I could not find a place called "${data?.query ?? 'that'}" in the geocoding data. Check the spelling, or add the country.`,
        );
      }
      const all: any[] = [...(data.candidates ?? [])];
      const exact = all.filter((candidate) => String(candidate.name ?? '').toLowerCase() === String(data.query ?? '').toLowerCase());
      const pool = (exact.length > 0 ? exact : all).sort((a, b) => (b.population ?? 0) - (a.population ?? 0));
      const namedCountry = pool.some((candidate) => text.toLowerCase().includes(String(candidate.country ?? '').toLowerCase()));
      const second = pool[1];
      const prominent = !second || (second.population ?? 0) === 0 || (pool[0].population ?? 0) >= 5 * (second.population ?? 0);
      if (pool.length > 1 && !prominent && !namedCountry) {
        const options = pool.slice(0, 3).map((candidate) => `${candidate.name}, ${candidate.country}`).join(' / ');
        return reply([], 'answered: ambiguous place', `There is more than one match: ${options}. Which one do you mean?`);
      }
      if (!find('get_forecast')) {
        const place = pool[0];
        const days = extractDays(text);
        return reply(
          [call('get_forecast', { latitude: place.latitude, longitude: place.longitude, days })],
          `weather -> get_forecast(${place.name}, ${days}d)`,
        );
      }
    }

    // Money.
    if (tasks.includes('money') && !find('convert_currency')) {
      const money = extractMoney(text);
      if (!money) return reply([], 'asked for a currency pair', 'Which amount and which two currency codes should I convert? For example: 2000 EGP to EUR.');
      return reply([call('convert_currency', money)], `money -> convert_currency(${money.amount} ${money.from}->${money.to})`);
    }

    // Country facts.
    if (tasks.includes('country') && !find('country_facts')) {
      const country = extractCountry(text);
      if (!country) return reply([], 'asked for a country', 'Which country should I look up?');
      return reply([call('country_facts', { country })], `country -> country_facts(${country})`);
    }

    // Everything the question asked for has been fetched: answer from it.
    const parts: string[] = [];
    if (tasks.includes('weather')) parts.push(weatherAnswer(find('geocode_city')?.data, find('get_forecast')?.data));
    if (tasks.includes('money')) parts.push(moneyAnswer(find('convert_currency')?.data));
    if (tasks.includes('country')) parts.push(countryAnswer(find('country_facts')?.data));
    return reply([], `answered: ${tasks.join(' + ')}`, parts.join('\n'));
  },
};
