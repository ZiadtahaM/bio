import { z } from 'zod';
import { config } from './config.js';
import type { ToolSpec } from './types.js';

/**
 * Four read-only tools over free public APIs. No keys, no side effects:
 * the agent can look things up, and it cannot change anything.
 */

const CACHE_TTL_MS = 5 * 60 * 1000;
const cache = new Map<string, { at: number; value: unknown }>();

async function getJson(url: string): Promise<any> {
  const cached = cache.get(url);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.value;

  let response: Response;
  try {
    response = await fetch(url, {
      headers: { 'user-agent': 'trip-brief/1.0 (small public demo agent)' },
      signal: AbortSignal.timeout(config.toolTimeoutMs),
    });
  } catch (error) {
    throw new Error(`network error calling ${new URL(url).host}: ${(error as Error).message}`);
  }
  if (!response.ok) {
    throw new Error(`upstream HTTP ${response.status} from ${new URL(url).host}`);
  }
  const json = await response.json();
  cache.set(url, { at: Date.now(), value: json });
  return json;
}

const WMO: Record<number, string> = {
  0: 'clear sky', 1: 'mainly clear', 2: 'partly cloudy', 3: 'overcast',
  45: 'fog', 48: 'depositing rime fog', 51: 'light drizzle', 53: 'drizzle',
  55: 'dense drizzle', 56: 'freezing drizzle', 57: 'dense freezing drizzle',
  61: 'slight rain', 63: 'rain', 65: 'heavy rain', 66: 'freezing rain',
  67: 'heavy freezing rain', 71: 'slight snow', 73: 'snow', 75: 'heavy snow',
  77: 'snow grains', 80: 'slight rain showers', 81: 'rain showers',
  82: 'violent rain showers', 85: 'snow showers', 86: 'heavy snow showers',
  95: 'thunderstorm', 96: 'thunderstorm with slight hail', 99: 'thunderstorm with heavy hail',
};

const geocodeArgs = z.object({ name: z.string().min(1).max(80) });
const forecastArgs = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  days: z.number().int().min(1).max(7).default(3),
});
const convertArgs = z.object({
  amount: z.number().min(0).max(1_000_000_000),
  from: z.string().length(3),
  to: z.string().length(3),
});
const countryArgs = z.object({ country: z.string().min(2).max(80) });

async function geocodeCity(raw: unknown) {
  const { name } = geocodeArgs.parse(raw);
  const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(name)}&count=5&language=en&format=json`;
  const data = await getJson(url);
  const results = Array.isArray(data?.results) ? data.results.slice(0, 5) : [];
  if (results.length === 0) {
    return { found: false, query: name, note: 'No place matched this name.' };
  }
  return {
    found: true,
    query: name,
    candidates: results.map((r: any) => ({
      name: r.name,
      country: r.country,
      country_code: r.country_code,
      admin1: r.admin1 ?? null,
      latitude: r.latitude,
      longitude: r.longitude,
      timezone: r.timezone,
      population: r.population ?? null,
    })),
  };
}

async function getForecast(raw: unknown) {
  const { latitude, longitude, days } = forecastArgs.parse(raw);
  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${latitude}&longitude=${longitude}` +
    `&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max,precipitation_sum,weather_code` +
    `&timezone=auto&forecast_days=${days}`;
  const data = await getJson(url);
  const daily = data?.daily;
  if (!daily?.time?.length) throw new Error('forecast API returned no daily data');
  const out = daily.time.map((date: string, i: number) => ({
    date,
    max_c: daily.temperature_2m_max[i],
    min_c: daily.temperature_2m_min[i],
    precipitation_probability_max: daily.precipitation_probability_max?.[i] ?? null,
    precipitation_mm: daily.precipitation_sum?.[i] ?? null,
    conditions: WMO[daily.weather_code?.[i]] ?? `code ${daily.weather_code?.[i]}`,
  }));
  return { latitude, longitude, timezone: data.timezone, days: out, source: 'open-meteo.com' };
}

async function convertCurrency(raw: unknown) {
  const { amount, from, to } = convertArgs.parse(raw);
  const url = `https://open.er-api.com/v6/latest/${from.toUpperCase()}`;
  const data = await getJson(url);
  if (data?.result !== 'success' || !data?.rates) {
    throw new Error(`currency API returned ${data?.result ?? 'no result'} for ${from}`);
  }
  const rate = data.rates[to.toUpperCase()];
  if (typeof rate !== 'number') {
    return { ok: false, note: `No rate for ${to.toUpperCase()} in this table.`, available: Object.keys(data.rates).length };
  }
  return {
    amount,
    from: from.toUpperCase(),
    to: to.toUpperCase(),
    rate,
    converted: Number((amount * rate).toFixed(2)),
    rate_date: data.time_last_update_utc ?? null,
    source: 'open.er-api.com (daily rates)',
  };
}

async function countryFacts(raw: unknown) {
  const { country } = countryArgs.parse(raw);
  const data = await getJson('https://api.worldbank.org/v2/country?format=json&per_page=400');
  const rows: any[] = Array.isArray(data?.[1]) ? data[1] : [];
  const needle = country.trim().toLowerCase();
  const match =
    rows.find((row) => String(row.name ?? '').toLowerCase() === needle) ??
    rows.find((row) => String(row.name ?? '').toLowerCase().startsWith(needle)) ??
    rows.find((row) => String(row.name ?? '').toLowerCase().includes(needle));
  if (!match) return { found: false, query: country };
  return {
    found: true,
    name: match.name,
    iso3: match.id,
    iso2: match.iso2Code,
    capital: match.capitalCity || null,
    region: match.region?.value ?? null,
    income_level: match.incomeLevel?.value ?? null,
    latitude: match.latitude ? Number(match.latitude) : null,
    longitude: match.longitude ? Number(match.longitude) : null,
    source: 'api.worldbank.org',
    wikipedia: `https://en.wikipedia.org/wiki/${encodeURIComponent(String(match.name).replace(/ /g, '_'))}`,
  };
}

export const TOOL_SPECS: ToolSpec[] = [
  {
    type: 'function',
    function: {
      name: 'geocode_city',
      description:
        'Look up a city or place name and get its coordinates, country and timezone. Call this first for any weather question about a place.',
      parameters: {
        type: 'object',
        properties: { name: { type: 'string', description: 'City or place name, for example "Berlin" or "Alexandria, Egypt".' } },
        required: ['name'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_forecast',
      description:
        'Daily weather forecast for a coordinate: min/max temperature in Celsius, precipitation chance and total, and conditions. Use the latitude and longitude returned by geocode_city.',
      parameters: {
        type: 'object',
        properties: {
          latitude: { type: 'number', description: 'Latitude from geocode_city.' },
          longitude: { type: 'number', description: 'Longitude from geocode_city.' },
          days: { type: 'integer', minimum: 1, maximum: 7, description: 'How many days to return, starting today. Default 3.' },
        },
        required: ['latitude', 'longitude'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'convert_currency',
      description: 'Convert an amount between two ISO 4217 currency codes using the latest daily reference rate. Returns the rate and the date it is from.',
      parameters: {
        type: 'object',
        properties: {
          amount: { type: 'number', description: 'Amount to convert.' },
          from: { type: 'string', description: 'Three-letter source currency code, for example EGP.' },
          to: { type: 'string', description: 'Three-letter target currency code, for example EUR.' },
        },
        required: ['amount', 'from', 'to'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'country_facts',
      description: 'Structured facts about a country: capital city, region, income level and coordinates, from the World Bank country table.',
      parameters: {
        type: 'object',
        properties: { country: { type: 'string', description: 'Country name, for example "Japan".' } },
        required: ['country'],
        additionalProperties: false,
      },
    },
  },
];

export type ToolResult = { ok: true; result: unknown } | { ok: false; error: string };

export async function runTool(name: string, args: unknown): Promise<ToolResult> {
  try {
    switch (name) {
      case 'geocode_city':
        return { ok: true, result: await geocodeCity(args) };
      case 'get_forecast':
        return { ok: true, result: await getForecast(args) };
      case 'convert_currency':
        return { ok: true, result: await convertCurrency(args) };
      case 'country_facts':
        return { ok: true, result: await countryFacts(args) };
      default:
        return { ok: false, error: `Unknown tool: ${name}` };
    }
  } catch (error) {
    return { ok: false, error: (error as Error).message };
  }
}
