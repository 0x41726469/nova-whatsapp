import { z } from 'zod';
import type { CommandHandler, Plugin } from '../../core/types.js';

export class MathParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MathParseError';
  }
}

type Token =
  | { type: 'number'; value: number }
  | { type: 'ident'; value: string }
  | { type: 'op'; value: string }
  | { type: 'lparen' }
  | { type: 'rparen' };

const MATH_FUNCTIONS: Record<string, (x: number) => number> = {
  sqrt: Math.sqrt,
  abs: Math.abs,
  round: Math.round,
  floor: Math.floor,
  ceil: Math.ceil,
  sin: Math.sin,
  cos: Math.cos,
  tan: Math.tan,
  log: Math.log,
};

const MATH_CONSTANTS: Record<string, number> = {
  pi: Math.PI,
  e: Math.E,
};

function tokenizeMath(input: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;

  while (i < input.length) {
    const ch = input[i]!;
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }

    if (/[0-9.]/.test(ch)) {
      let numStr = '';
      let dotCount = 0;
      while (i < input.length && /[0-9.]/.test(input[i]!)) {
        if (input[i] === '.') {
          dotCount += 1;
          if (dotCount > 1) {
            throw new MathParseError('Invalid number format');
          }
        }
        numStr += input[i];
        i += 1;
      }
      const value = Number(numStr);
      if (!Number.isFinite(value)) {
        throw new MathParseError(`Invalid number "${numStr}"`);
      }
      tokens.push({ type: 'number', value });
      continue;
    }

    if (/[a-zA-Z_]/.test(ch)) {
      let ident = '';
      while (i < input.length && /[a-zA-Z0-9_]/.test(input[i]!)) {
        ident += input[i];
        i += 1;
      }
      tokens.push({ type: 'ident', value: ident.toLowerCase() });
      continue;
    }

    if (ch === '(') {
      tokens.push({ type: 'lparen' });
      i += 1;
      continue;
    }
    if (ch === ')') {
      tokens.push({ type: 'rparen' });
      i += 1;
      continue;
    }
    if ('+-*/%^'.includes(ch)) {
      tokens.push({ type: 'op', value: ch });
      i += 1;
      continue;
    }

    throw new MathParseError(`Unsupported character "${ch}"`);
  }

  return tokens;
}

/**
 * Safe recursive-descent math expression evaluator without eval() or new Function().
 */
export function evaluateMathExpression(rawExpression: string): number {
  const expr = rawExpression.trim();
  if (!expr) {
    throw new MathParseError('Expression cannot be empty');
  }
  if (expr.length > 200) {
    throw new MathParseError('Expression exceeds maximum length of 200 characters');
  }

  const tokens = tokenizeMath(expr);
  let pos = 0;

  const peek = (): Token | undefined => tokens[pos];
  const consume = (): Token => {
    const token = tokens[pos];
    if (!token) {
      throw new MathParseError('Unexpected end of expression');
    }
    pos += 1;
    return token;
  };

  const parseExpression = (): number => parseAddSub();

  const parseAddSub = (): number => {
    let left = parseMulDiv();
    while (true) {
      const token = peek();
      if (token?.type === 'op' && (token.value === '+' || token.value === '-')) {
        consume();
        const right = parseMulDiv();
        left = token.value === '+' ? left + right : left - right;
      } else {
        break;
      }
    }
    return left;
  };

  const parseMulDiv = (): number => {
    let left = parsePower();
    while (true) {
      const token = peek();
      if (
        token?.type === 'op' &&
        (token.value === '*' || token.value === '/' || token.value === '%')
      ) {
        consume();
        const right = parsePower();
        if ((token.value === '/' || token.value === '%') && right === 0) {
          throw new MathParseError('Division or modulo by zero');
        }
        left =
          token.value === '*'
            ? left * right
            : token.value === '/'
              ? left / right
              : left % right;
      } else {
        break;
      }
    }
    return left;
  };

  const parsePower = (): number => {
    const base = parseUnary();
    const token = peek();
    if (token?.type === 'op' && token.value === '^') {
      consume();
      const exponent = parsePower();
      return base ** exponent;
    }
    return base;
  };

  const parseUnary = (): number => {
    const token = peek();
    if (token?.type === 'op' && (token.value === '+' || token.value === '-')) {
      consume();
      const val = parseUnary();
      return token.value === '-' ? -val : val;
    }
    return parsePrimary();
  };

  const parsePrimary = (): number => {
    const token = consume();
    if (token.type === 'number') {
      return token.value;
    }

    if (token.type === 'lparen') {
      const val = parseExpression();
      const closing = peek();
      if (closing?.type !== 'rparen') {
        throw new MathParseError('Missing closing parenthesis ")"');
      }
      consume();
      return val;
    }

    if (token.type === 'ident') {
      if (token.value in MATH_CONSTANTS) {
        return MATH_CONSTANTS[token.value]!;
      }

      const fn = MATH_FUNCTIONS[token.value];
      if (!fn) {
        throw new MathParseError(`Unknown identifier "${token.value}"`);
      }

      const nextToken = peek();
      if (nextToken?.type !== 'lparen') {
        throw new MathParseError(`Function "${token.value}" requires parentheses`);
      }
      consume();
      const arg = parseExpression();
      const closing = peek();
      if (closing?.type !== 'rparen') {
        throw new MathParseError(`Missing closing parenthesis for "${token.value}()"`);
      }
      consume();
      return fn(arg);
    }

    throw new MathParseError('Unexpected token in expression');
  };

  const result = parseExpression();
  if (pos < tokens.length) {
    throw new MathParseError('Unexpected trailing tokens in expression');
  }
  if (!Number.isFinite(result)) {
    throw new MathParseError('Result is not a finite number');
  }
  return result;
}

const geocodingResponseSchema = z.object({
  results: z
    .array(
      z.object({
        name: z.string(),
        country: z.string().optional(),
        latitude: z.number(),
        longitude: z.number(),
      }),
    )
    .optional(),
});

const forecastResponseSchema = z.object({
  current: z.object({
    temperature_2m: z.number(),
    relative_humidity_2m: z.number().optional(),
    apparent_temperature: z.number().optional(),
    wind_speed_10m: z.number().optional(),
    weather_code: z.number().int().optional(),
  }),
});

const WMO_WEATHER_CODES: Record<number, string> = {
  0: 'Clear sky',
  1: 'Mainly clear',
  2: 'Partly cloudy',
  3: 'Overcast',
  45: 'Fog',
  48: 'Depositing rime fog',
  51: 'Light drizzle',
  53: 'Moderate drizzle',
  55: 'Dense drizzle',
  61: 'Slight rain',
  63: 'Moderate rain',
  65: 'Heavy rain',
  71: 'Slight snow',
  80: 'Rain showers',
  95: 'Thunderstorm',
};

export interface WeatherResult {
  location: string;
  temperatureC: number;
  apparentTemperatureC?: number;
  humidityPct?: number;
  windSpeedKmh?: number;
  condition: string;
}

export async function fetchWeather(
  city: string,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<WeatherResult> {
  const geoUrl = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1&language=en&format=json`;
  const geoRes = await fetchImpl(geoUrl, { signal: AbortSignal.timeout(10000) });
  if (!geoRes.ok) {
    throw new Error(`Geocoding service failed (${geoRes.status})`);
  }

  const geoParsed = geocodingResponseSchema.safeParse(await geoRes.json());
  if (!geoParsed.success) {
    throw new Error('Invalid geocoding response');
  }

  const place = geoParsed.data.results?.[0];
  if (!place) {
    throw new Error(`City "${city}" not found`);
  }

  const forecastUrl = `https://api.open-meteo.com/v1/forecast?latitude=${place.latitude}&longitude=${place.longitude}&current=temperature_2m,relative_humidity_2m,apparent_temperature,wind_speed_10m,weather_code&timezone=auto`;
  const forecastRes = await fetchImpl(forecastUrl, { signal: AbortSignal.timeout(10000) });
  if (!forecastRes.ok) {
    throw new Error(`Weather service failed (${forecastRes.status})`);
  }

  const forecastParsed = forecastResponseSchema.safeParse(await forecastRes.json());
  if (!forecastParsed.success) {
    throw new Error('Invalid weather forecast response');
  }

  const current = forecastParsed.data.current;
  const condition =
    current.weather_code !== undefined
      ? (WMO_WEATHER_CODES[current.weather_code] ?? `Code ${current.weather_code}`)
      : 'Unknown';

  return {
    location: place.country ? `${place.name}, ${place.country}` : place.name,
    temperatureC: current.temperature_2m,
    ...(current.apparent_temperature !== undefined
      ? { apparentTemperatureC: current.apparent_temperature }
      : {}),
    ...(current.relative_humidity_2m !== undefined
      ? { humidityPct: current.relative_humidity_2m }
      : {}),
    ...(current.wind_speed_10m !== undefined ? { windSpeedKmh: current.wind_speed_10m } : {}),
    condition,
  };
}

const calcCommand: CommandHandler = {
  name: 'calc',
  aliases: ['math'],
  description: 'Evaluate a mathematical expression safely',
  permission: 'public',
  cooldownMs: 1000,
  async execute(ctx) {
    const expr = ctx.command.rawArgs.trim();
    if (!expr) {
      await ctx.reply(`Usage: ${ctx.command.prefix}calc <expression>`);
      return;
    }

    try {
      const result = evaluateMathExpression(expr);
      const formatted = Number.isInteger(result) ? String(result) : String(Number(result.toFixed(8)));
      await ctx.reply(`${expr} = *${formatted}*`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await ctx.reply(`Invalid expression: ${message}`);
    }
  },
};

const weatherCommand: CommandHandler = {
  name: 'weather',
  aliases: ['cuaca'],
  description: 'Check current weather for a city (via Open-Meteo)',
  permission: 'public',
  cooldownMs: 3000,
  async execute(ctx) {
    const city = ctx.command.rawArgs.trim();
    if (!city) {
      await ctx.reply(`Kota mana nih? Contoh: ${ctx.command.prefix}weather Jakarta`);
      return;
    }

    try {
      const weather = await fetchWeather(city);
      const lines = [
        `*Cuaca ${weather.location}*`,
        `- Kondisi: ${weather.condition}`,
        `- Suhu: ${weather.temperatureC} °C`,
        ...(weather.apparentTemperatureC !== undefined
          ? [`- Berasa kayak: ${weather.apparentTemperatureC} °C`]
          : []),
        ...(weather.humidityPct !== undefined ? [`- Kelembapan: ${weather.humidityPct}%`] : []),
        ...(weather.windSpeedKmh !== undefined ? [`- Angin: ${weather.windSpeedKmh} km/jam`] : []),
      ];
      await ctx.reply(lines.join('\n'));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await ctx.reply(`Gagal cek cuaca nih: ${message}`);
    }
  },
};

export const utilityPlugin: Plugin = {
  name: 'utility',
  version: '1.0.0',
  description: 'Everyday utility tools: safe calculator and weather lookup',
  defaultEnabled: true,
  defaultConfig: {},
  commands: [calcCommand, weatherCommand],
};

export default utilityPlugin;
