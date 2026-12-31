import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config();

const booleanStringSchema = z
  .enum(['true', 'false', '1', '0'])
  .default('false')
  .transform((val) => val === 'true' || val === '1');

const defaultTrueBooleanSchema = z
  .enum(['true', 'false', '1', '0'])
  .default('true')
  .transform((val) => val === 'true' || val === '1');

const commaSeparatedListSchema = z
  .string()
  .default('')
  .transform((val) =>
    val
      .split(',')
      .map((item) => item.trim())
      .filter((item) => item.length > 0),
  );

const aiFallbackDefault = 'groq,openrouter,gemini,dashscope,nvidia,cloudflare,opencode';

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
    BOT_NAME: z.string().trim().min(1).default('NOVA'),
    COMMAND_PREFIX: z.string().trim().min(1).max(5).default('!'),
    WA_AUTH_DB_PATH: z.string().trim().min(1).default('./data/baileys-auth.db'),
    ALLOW_SELF_MESSAGES: booleanStringSchema,
    OWNER_NUMBERS: commaSeparatedListSchema,
    OWNER_LIDS: commaSeparatedListSchema,
    ALLOWED_GROUP_IDS: commaSeparatedListSchema,
    ALLOWED_DM_NUMBERS: commaSeparatedListSchema,
    CHAT_MODE_ENABLED: defaultTrueBooleanSchema,
    RECONNECT_BASE_DELAY_MS: z.coerce.number().int().min(500).default(2000),
    RECONNECT_MAX_DELAY_MS: z.coerce.number().int().min(1000).default(60000),
    SENT_MESSAGE_CACHE_SIZE: z.coerce.number().int().min(50).max(10000).default(500),
    MESSAGE_DEDUP_CACHE_SIZE: z.coerce.number().int().min(50).max(20000).default(1000),
    RETRY_MESSAGE_CACHE_SIZE: z.coerce.number().int().min(50).max(10000).default(500),
    SUPABASE_ENABLED: booleanStringSchema,
    SUPABASE_URL: z.string().trim().default(''),
    SUPABASE_SECRET_KEY: z.string().trim().default(''),

    AI_ENABLED: booleanStringSchema,
    AI_DEFAULT_PROVIDER: z.string().trim().toLowerCase().default(''),
    AI_DEFAULT_MODEL: z.string().trim().default(''),
    AI_FALLBACK_ORDER: z
      .string()
      .default(aiFallbackDefault)
      .transform((val) =>
        val
          .split(',')
          .map((item) => item.trim().toLowerCase())
          .filter((item) => item.length > 0),
      ),
    AI_REQUEST_TIMEOUT_MS: z.coerce.number().int().min(1000).max(180000).default(30000),
    AI_MAX_RETRIES: z.coerce.number().int().min(0).max(5).default(1),
    AI_MAX_HISTORY_MESSAGES: z.coerce.number().int().min(0).max(100).default(12),
    AI_USER_HOURLY_LIMIT: z.coerce.number().int().min(1).max(500).default(30),
    AI_MEDIA_HOURLY_LIMIT: z.coerce.number().int().min(1).max(200).default(10),
    AI_MULTI_HOURLY_LIMIT: z.coerce.number().int().min(1).max(200).default(10),
    AI_ALLOW_PAID_MULTIMODAL: booleanStringSchema,
    AI_VISION_PROVIDERS: z
      .string()
      .default('gemini,openrouter,nvidia,dashscope,cloudflare,groq,vercel')
      .transform((val) =>
        val
          .split(',')
          .map((item) => item.trim().toLowerCase())
          .filter((item) => item.length > 0),
      ),
    AI_VISION_MODEL: z.string().trim().default(''),
    GEMINI_VISION_MODEL: z.string().trim().default(''),
    OPENROUTER_VISION_MODEL: z.string().trim().default(''),
    OPENROUTER_PDF_MODEL: z.string().trim().default(''),
    NVIDIA_VISION_MODEL: z.string().trim().default(''),
    DASHSCOPE_VISION_MODEL: z.string().trim().default(''),
    CLOUDFLARE_VISION_MODEL: z.string().trim().default(''),
    GROQ_VISION_MODEL: z.string().trim().default(''),
    VERCEL_VISION_MODEL: z.string().trim().default(''),
    AI_STT_API_KEY: z.string().trim().default(''),
    AI_STT_BASE_URL: z.string().trim().default(''),
    AI_STT_MODEL: z.string().trim().default('whisper-large-v3-turbo'),
    AI_TTS_API_KEY: z.string().trim().default(''),
    AI_TTS_BASE_URL: z.string().trim().default('https://api.openai.com/v1'),
    AI_TTS_MODEL: z.string().trim().default('tts-1'),
    AI_TTS_VOICE: z.string().trim().default('alloy'),
    AI_IMAGE_ENABLED: booleanStringSchema,
    AI_IMAGE_API_KEY: z.string().trim().default(''),
    AI_IMAGE_BASE_URL: z.string().trim().default('https://api.openai.com/v1'),
    AI_IMAGE_MODEL: z.string().trim().default(''),

    OPENROUTER_API_KEY: z.string().trim().default(''),
    OPENROUTER_BASE_URL: z.string().trim().default('https://openrouter.ai/api/v1'),
    OPENROUTER_DEFAULT_MODEL: z.string().trim().default(''),
    OPENROUTER_SITE_URL: z.string().trim().default(''),
    OPENROUTER_APP_NAME: z.string().trim().default('NOVA'),

    GROQ_API_KEY: z.string().trim().default(''),
    GROQ_BASE_URL: z.string().trim().default('https://api.groq.com/openai/v1'),
    GROQ_DEFAULT_MODEL: z.string().trim().default(''),

    DASHSCOPE_API_KEY: z.string().trim().default(''),
    DASHSCOPE_BASE_URL: z
      .string()
      .trim()
      .default('https://dashscope-intl.aliyuncs.com/compatible-mode/v1'),
    DASHSCOPE_DEFAULT_MODEL: z.string().trim().default(''),

    OPENCODE_ZEN_API_KEY: z.string().trim().default(''),
    OPENCODE_BASE_URL: z.string().trim().default('https://opencode.ai/inference/openai/v1'),
    OPENCODE_DEFAULT_MODEL: z.string().trim().default(''),

    NVIDIA_API_KEY: z.string().trim().default(''),
    NVIDIA_BASE_URL: z.string().trim().default('https://integrate.api.nvidia.com/v1'),
    NVIDIA_DEFAULT_MODEL: z.string().trim().default(''),

    CLOUDFLARE_ACCOUNT_ID: z.string().trim().default(''),
    CLOUDFLARE_API_TOKEN: z.string().trim().default(''),
    CLOUDFLARE_AI_DEFAULT_MODEL: z.string().trim().default(''),

    GEMINI_API_KEY: z.string().trim().default(''),
    GEMINI_BASE_URL: z.string().trim().default('https://generativelanguage.googleapis.com/v1beta'),
    GEMINI_DEFAULT_MODEL: z.string().trim().default(''),

    VERCEL_AI_GATEWAY_API_KEY: z.string().trim().default(''),
    VERCEL_AI_GATEWAY_BASE_URL: z.string().trim().default('https://ai-gateway.vercel.sh/v1'),
    VERCEL_DEFAULT_MODEL: z.string().trim().default(''),

    FFMPEG_PATH: z.string().trim().default(''),
    FFPROBE_PATH: z.string().trim().default(''),

    YTDLP_PATH: z.string().trim().default(''),
    YTDLP_TIMEOUT_MS: z.coerce.number().int().min(10000).max(300000).default(90000),
    YTDLP_MAX_FILESIZE_MB: z.coerce.number().int().min(1).max(100).default(25),
    YTDLP_MAX_CONCURRENT: z.coerce.number().int().min(1).max(5).default(2),

    RMBG_DEFAULT_MODEL: z.enum(['small', 'medium']).default('small'),
    RMBG_MAX_DIMENSION: z.coerce.number().int().min(256).max(2048).default(1280),
    RMBG_TIMEOUT_MS: z.coerce.number().int().min(10000).max(180000).default(60000),
    SCREENSHOT_TIMEOUT_MS: z.coerce.number().int().min(5000).max(90000).default(30000),
    SCREENSHOT_MAX_BYTES: z.coerce.number().int().min(524288).max(15728640).default(5242880),
    PLAYWRIGHT_IDLE_CLOSE_MS: z.coerce.number().int().min(10000).max(600000).default(120000),

    NETTOOLS_ALLOW_PRIVATE: booleanStringSchema,
    UPTIME_POLL_INTERVAL_MS: z.coerce.number().int().min(15000).max(3600000).default(60000),
    UPTIME_MAX_PER_USER: z.coerce.number().int().min(1).max(20).default(5),

    SEARCH_PROVIDER: z.enum(['tavily', 'searxng']).default('tavily'),
    TAVILY_API_KEY: z.string().trim().default(''),
    SEARXNG_BASE_URL: z.string().trim().default(''),
    VT_API_KEY: z.string().trim().default(''),
    URLHAUS_AUTH_KEY: z.string().trim().default(''),

    SESSION_BACKUP_KEY: z.string().trim().default(''),
    BACKUP_DIR: z.string().trim().min(1).default('./backups'),
    BACKUP_MAX_FILES: z.coerce.number().int().min(1).max(50).default(5),
    LOG_BUFFER_SIZE: z.coerce.number().int().min(20).max(1000).default(200),

    ERROR_ALERT_ENABLED: defaultTrueBooleanSchema,
    ERROR_ALERT_COOLDOWN_MS: z.coerce.number().int().min(5000).max(3600000).default(300000),
    ERROR_ALERT_MAX_PER_HOUR: z.coerce.number().int().min(1).max(100).default(10),
    TASK_STALE_TIMEOUT_MS: z.coerce.number().int().min(30000).max(3600000).default(300000),
    INSTANCE_LOCK_FILE: z.string().trim().min(1).default('./.nova.lock'),

    AUTO_TYPING_INDICATOR: defaultTrueBooleanSchema,
    STATUS_MONITOR_ENABLED: defaultTrueBooleanSchema,
    STATUS_AUTO_READ: booleanStringSchema,
    STATUS_BUFFER_SIZE: z.coerce.number().int().min(5).max(200).default(50),
    MARK_ONLINE_ON_CONNECT: booleanStringSchema,

    INTERACTIVE_MESSAGES_ENABLED: defaultTrueBooleanSchema,
    GROUP_METADATA_CACHE_TTL_MS: z.coerce.number().int().min(10000).max(3600000).default(300000),

    EMAIL_ENABLED: booleanStringSchema,
    EMAIL_IMAP_HOST: z.string().trim().default(''),
    EMAIL_IMAP_PORT: z.coerce.number().int().min(1).max(65535).default(993),
    EMAIL_IMAP_USER: z.string().trim().default(''),
    EMAIL_IMAP_PASS: z.string().default(''),
    EMAIL_SMTP_HOST: z.string().trim().default(''),
    EMAIL_SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(465),
    EMAIL_SMTP_USER: z.string().trim().default(''),
    EMAIL_SMTP_PASS: z.string().default(''),
    EMAIL_FROM: z.string().trim().default(''),
    RESEND_API_KEY: z.string().trim().default(''),
  })
  .superRefine((data, ctx) => {
    if (data.RECONNECT_MAX_DELAY_MS < data.RECONNECT_BASE_DELAY_MS) {
      ctx.addIssue({
        code: 'custom',
        path: ['RECONNECT_MAX_DELAY_MS'],
        message: 'must be >= RECONNECT_BASE_DELAY_MS',
      });
    }

    if (data.SUPABASE_ENABLED) {
      if (!data.SUPABASE_URL) {
        ctx.addIssue({
          code: 'custom',
          path: ['SUPABASE_URL'],
          message: 'is required when SUPABASE_ENABLED=true',
        });
      } else {
        try {
          const parsedUrl = new URL(data.SUPABASE_URL);
          if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') {
            ctx.addIssue({
              code: 'custom',
              path: ['SUPABASE_URL'],
              message: 'must be an http or https URL',
            });
          }
        } catch {
          ctx.addIssue({
            code: 'custom',
            path: ['SUPABASE_URL'],
            message: 'must be a valid URL',
          });
        }
      }

      if (!data.SUPABASE_SECRET_KEY) {
        ctx.addIssue({
          code: 'custom',
          path: ['SUPABASE_SECRET_KEY'],
          message: 'is required when SUPABASE_ENABLED=true',
        });
      }
    }

    if (data.AI_ENABLED) {
      const configuredProviders = getConfiguredAIProviderNames(data);
      if (configuredProviders.length === 0) {
        ctx.addIssue({
          code: 'custom',
          path: ['AI_ENABLED'],
          message: 'requires at least one AI provider API key/token to be configured',
        });
      }

      if (data.AI_DEFAULT_PROVIDER && !configuredProviders.includes(data.AI_DEFAULT_PROVIDER)) {
        ctx.addIssue({
          code: 'custom',
          path: ['AI_DEFAULT_PROVIDER'],
          message: `provider "${data.AI_DEFAULT_PROVIDER}" is not configured or unknown`,
        });
      }
    }
  });

export type EnvConfig = z.infer<typeof envSchema>;

export function getConfiguredAIProviderNames(
  env: Pick<
    EnvConfig,
    | 'OPENROUTER_API_KEY'
    | 'GROQ_API_KEY'
    | 'DASHSCOPE_API_KEY'
    | 'OPENCODE_ZEN_API_KEY'
    | 'NVIDIA_API_KEY'
    | 'CLOUDFLARE_ACCOUNT_ID'
    | 'CLOUDFLARE_API_TOKEN'
    | 'GEMINI_API_KEY'
    | 'VERCEL_AI_GATEWAY_API_KEY'
  >,
): string[] {
  const active: string[] = [];
  if (env.GROQ_API_KEY) active.push('groq');
  if (env.OPENROUTER_API_KEY) active.push('openrouter');
  if (env.GEMINI_API_KEY) active.push('gemini');
  if (env.DASHSCOPE_API_KEY) active.push('dashscope');
  if (env.NVIDIA_API_KEY) active.push('nvidia');
  if (env.CLOUDFLARE_ACCOUNT_ID && env.CLOUDFLARE_API_TOKEN) active.push('cloudflare');
  if (env.OPENCODE_ZEN_API_KEY) active.push('opencode');
  if (env.VERCEL_AI_GATEWAY_API_KEY) active.push('vercel');
  return active;
}

/**
 * Validates environment variables fail-fast at startup.
 */
export function loadEnvConfig(rawEnv: NodeJS.ProcessEnv = process.env): EnvConfig {
  const parsed = envSchema.safeParse(rawEnv);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${issues}`);
  }

  return parsed.data;
}
