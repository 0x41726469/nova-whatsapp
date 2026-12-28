export type LogLevelName = 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace';

export interface LogEntry {
  timestamp: string;
  level: LogLevelName;
  scope: string;
  message: string;
}

const SECRET_PATTERNS: RegExp[] = [
  /\bsk-[a-zA-Z0-9_-]{10,}\b/g,
  /\bAIza[a-zA-Z0-9_-]{10,}\b/g,
  /\btvly-[a-zA-Z0-9_-]{8,}\b/g,
  /\bgsk_[a-zA-Z0-9_-]{10,}\b/g,
  /\bsb_secret_[a-zA-Z0-9_-]{8,}\b/g,
  /\beyJ[a-zA-Z0-9_-]{8,}\.[a-zA-Z0-9_-]{8,}\.[a-zA-Z0-9_-]{8,}\b/g,
  /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi,
  /((?:x-apikey|Auth-Key|Authorization)\s*[:=]\s*["']?)([^\s"',}]+)/gi,
];

const SENSITIVE_ENV_KEYS = [
  'SUPABASE_SECRET_KEY',
  'SUPABASE_SERVICE_ROLE_KEY',
  'SESSION_BACKUP_KEY',
  'OPENROUTER_API_KEY',
  'GROQ_API_KEY',
  'DASHSCOPE_API_KEY',
  'OPENCODE_ZEN_API_KEY',
  'NVIDIA_API_KEY',
  'CLOUDFLARE_API_TOKEN',
  'GEMINI_API_KEY',
  'VERCEL_AI_GATEWAY_API_KEY',
  'TAVILY_API_KEY',
  'VT_API_KEY',
  'URLHAUS_AUTH_KEY',
  'EMAIL_IMAP_PASS',
  'EMAIL_SMTP_PASS',
  'RESEND_API_KEY',
  'AI_STT_API_KEY',
  'AI_TTS_API_KEY',
  'AI_IMAGE_API_KEY',
] as const;

export function getLoadedSensitiveEnvValues(env: NodeJS.ProcessEnv = process.env): string[] {
  const values: string[] = [];
  for (const key of SENSITIVE_ENV_KEYS) {
    const val = env[key]?.trim();
    if (val && val.length >= 8) {
      values.push(val);
    }
  }
  return values;
}

/**
 * Masks API keys, tokens, JWTs, auth headers, and sensitive env values from text.
 */
export function redactSecrets(
  text: string,
  extraSecrets: readonly string[] = getLoadedSensitiveEnvValues(),
): string {
  let result = text;

  for (const secret of extraSecrets) {
    if (secret && secret.length >= 8) {
      result = result.replaceAll(secret, '[REDACTED]');
    }
  }

  for (const pattern of SECRET_PATTERNS) {
    result = result.replace(pattern, (...args) => {
      if (args.length >= 4 && typeof args[1] === 'string' && typeof args[2] === 'string') {
        return `${args[1]}[REDACTED]`;
      }
      if (args.length >= 3 && typeof args[1] === 'string' && /^bearer\s+/i.test(args[1])) {
        return `${args[1]}[REDACTED]`;
      }
      return '[REDACTED]';
    });
  }

  return result;
}

export class LogRingBuffer {
  private entries: LogEntry[] = [];
  private maxSize: number;
  private extraSecrets: readonly string[];

  constructor(maxSize = 200, extraSecrets: readonly string[] = []) {
    this.maxSize = Math.max(1, maxSize);
    this.extraSecrets = extraSecrets;
  }

  configure(maxSize: number, extraSecrets: readonly string[] = []): void {
    this.maxSize = Math.max(1, maxSize);
    this.extraSecrets = extraSecrets;
    if (this.entries.length > this.maxSize) {
      this.entries = this.entries.slice(-this.maxSize);
    }
  }

  push(entry: LogEntry): void {
    const scrubbed: LogEntry = {
      timestamp: entry.timestamp,
      level: entry.level,
      scope: entry.scope,
      message: redactSecrets(entry.message, [
        ...this.extraSecrets,
        ...getLoadedSensitiveEnvValues(),
      ]),
    };

    if (this.entries.length >= this.maxSize) {
      this.entries.shift();
    }
    this.entries.push(scrubbed);
  }

  getRecent(limit = 15, levelFilter?: 'info' | 'warn' | 'error'): LogEntry[] {
    const cappedLimit = Math.max(1, Math.min(30, limit));
    const filtered = levelFilter
      ? this.entries.filter((e) => {
          if (levelFilter === 'error') return e.level === 'error' || e.level === 'fatal';
          if (levelFilter === 'warn') {
            return e.level === 'warn' || e.level === 'error' || e.level === 'fatal';
          }
          return e.level !== 'debug' && e.level !== 'trace';
        })
      : this.entries;

    return filtered.slice(-cappedLimit);
  }

  size(): number {
    return this.entries.length;
  }

  clear(): void {
    this.entries = [];
  }
}

export const globalLogBuffer = new LogRingBuffer(200);
