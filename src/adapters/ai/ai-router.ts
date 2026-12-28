import type { EnvConfig } from '../../config/env.js';
import {
  AIError,
  parseModelSpec,
  type AIModelInfo,
  type AIProvider,
  type AIRequest,
  type AIResponse,
  type AIRouter,
} from '../../core/ai.js';
import type { AppLogger } from '../../utils/logger.js';
import { GeminiNativeProvider } from './gemini-native-provider.js';
import { OpenAICompatibleProvider } from './openai-compatible-provider.js';

export interface DefaultAIRouterOptions {
  enabled: boolean;
  providers: readonly AIProvider[];
  fallbackOrder: readonly string[];
  defaultProvider?: string;
  logger: AppLogger;
}

const FALLBACK_ELIGIBLE_CODES = new Set(['timeout', 'rate_limit', 'upstream', 'auth']);

export class DefaultAIRouter implements AIRouter {
  private readonly enabled: boolean;
  private readonly providers = new Map<string, AIProvider>();
  private readonly fallbackOrder: string[];
  private readonly defaultProviderName: string | undefined;
  private readonly logger: AppLogger;

  constructor(options: DefaultAIRouterOptions) {
    this.enabled = options.enabled;
    this.logger = options.logger.child({ module: 'ai-router' });

    for (const provider of options.providers) {
      this.providers.set(provider.name.toLowerCase(), provider);
    }

    this.fallbackOrder = options.fallbackOrder.map((p) => p.trim().toLowerCase());
    this.defaultProviderName = options.defaultProvider?.trim().toLowerCase() || undefined;
  }

  isEnabled(): boolean {
    return this.enabled && this.listConfiguredProviders().length > 0;
  }

  listConfiguredProviders(): string[] {
    const ordered: string[] = [];
    for (const name of this.fallbackOrder) {
      const provider = this.providers.get(name);
      if (provider?.isConfigured() && !ordered.includes(name)) {
        ordered.push(name);
      }
    }
    for (const [name, provider] of this.providers.entries()) {
      if (provider.isConfigured() && !ordered.includes(name)) {
        ordered.push(name);
      }
    }
    return ordered;
  }

  getDefaultTarget(): { provider: string; model: string } | null {
    if (!this.enabled) {
      return null;
    }

    const configured = this.listConfiguredProviders();
    if (configured.length === 0) {
      return null;
    }

    const primaryName =
      this.defaultProviderName && configured.includes(this.defaultProviderName)
        ? this.defaultProviderName
        : configured[0];

    if (!primaryName) {
      return null;
    }

    const provider = this.providers.get(primaryName);
    if (!provider) {
      return null;
    }

    return {
      provider: primaryName,
      model: provider.defaultModel,
    };
  }

  getProviderDefaultModel(providerName: string): string | null {
    if (!this.enabled) {
      return null;
    }
    const provider = this.providers.get(providerName.trim().toLowerCase());
    if (!provider || !provider.isConfigured() || !provider.defaultModel) {
      return null;
    }
    return provider.defaultModel;
  }

  resolveTarget(modelSpec?: string): { provider: string; model: string } {
    if (!this.enabled) {
      throw new AIError('not_configured', 'AI is disabled (AI_ENABLED=false)', {
        retryable: false,
      });
    }

    const knownNames = new Set(this.providers.keys());
    const defaultTarget = this.getDefaultTarget();

    if (modelSpec?.trim()) {
      const parsed = parseModelSpec(modelSpec, knownNames);
      if (parsed.provider) {
        const provider = this.providers.get(parsed.provider);
        if (!provider || !provider.isConfigured()) {
          throw new AIError(
            'not_configured',
            `AI provider "${parsed.provider}" is not configured`,
            { provider: parsed.provider, retryable: false },
          );
        }
        if (!parsed.model) {
          throw new AIError(
            'invalid_response',
            `Model ID cannot be empty for provider "${parsed.provider}"`,
            { provider: parsed.provider, retryable: false },
          );
        }
        return { provider: parsed.provider, model: parsed.model };
      }

      if (!defaultTarget) {
        throw new AIError('not_configured', 'No configured AI provider is available', {
          retryable: false,
        });
      }
      return { provider: defaultTarget.provider, model: parsed.model };
    }

    if (!defaultTarget || !defaultTarget.model) {
      throw new AIError(
        'not_configured',
        'No default AI model is configured. Set *_DEFAULT_MODEL or use !model set <provider:model>.',
        { retryable: false },
      );
    }

    return defaultTarget;
  }

  async generate(request: AIRequest): Promise<AIResponse> {
    const primary = this.resolveTarget(request.model);
    const primaryProvider = this.providers.get(primary.provider);
    if (!primaryProvider) {
      throw new AIError('not_configured', `AI provider "${primary.provider}" not found`, {
        provider: primary.provider,
        retryable: false,
      });
    }

    try {
      return await primaryProvider.generate({
        ...request,
        model: primary.model,
      });
    } catch (error) {
      const aiError =
        error instanceof AIError
          ? error
          : new AIError('upstream', error instanceof Error ? error.message : String(error), {
              provider: primary.provider,
              retryable: true,
              cause: error,
            });

      if (request.noFallback || !FALLBACK_ELIGIBLE_CODES.has(aiError.code)) {
        throw aiError;
      }

      const fallbackCandidates = this.listConfiguredProviders().filter(
        (name) => name !== primary.provider,
      );

      let lastError: AIError = aiError;
      for (const candidateName of fallbackCandidates) {
        const candidate = this.providers.get(candidateName);
        if (!candidate || !candidate.defaultModel) {
          continue;
        }

        this.logger.warn(
          {
            fromProvider: primary.provider,
            toProvider: candidateName,
            reason: lastError.code,
          },
          'Primary AI provider failed; falling back to next provider',
        );

        try {
          return await candidate.generate({
            ...request,
            model: candidate.defaultModel,
          });
        } catch (fallbackErr) {
          lastError =
            fallbackErr instanceof AIError
              ? fallbackErr
              : new AIError(
                  'upstream',
                  fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr),
                  { provider: candidateName, retryable: true, cause: fallbackErr },
                );
        }
      }

      throw lastError;
    }
  }

  async listModels(providerName?: string): Promise<AIModelInfo[]> {
    if (!this.enabled) {
      return [];
    }

    if (providerName?.trim()) {
      const provider = this.providers.get(providerName.trim().toLowerCase());
      if (!provider || !provider.isConfigured()) {
        return [];
      }
      return provider.listModels();
    }

    const configured = this.listConfiguredProviders();
    const results = await Promise.all(
      configured.map((name) => this.providers.get(name)?.listModels() ?? Promise.resolve([])),
    );
    return results.flat();
  }
}

export function createAIRouterFromEnv(env: EnvConfig, logger: AppLogger): AIRouter {
  const fallbackModel = env.AI_DEFAULT_MODEL;
  const openRouterHeaders: Record<string, string> = {};
  if (env.OPENROUTER_SITE_URL) {
    openRouterHeaders['HTTP-Referer'] = env.OPENROUTER_SITE_URL;
  }
  if (env.OPENROUTER_APP_NAME) {
    openRouterHeaders['X-OpenRouter-Title'] = env.OPENROUTER_APP_NAME;
  }

  const cloudflareBaseUrl = env.CLOUDFLARE_ACCOUNT_ID
    ? `https://api.cloudflare.com/client/v4/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/ai/v1`
    : '';

  const providers: AIProvider[] = [
    new OpenAICompatibleProvider({
      name: 'groq',
      apiKey: env.GROQ_API_KEY,
      baseUrl: env.GROQ_BASE_URL,
      defaultModel: env.GROQ_DEFAULT_MODEL || fallbackModel || 'openai/gpt-oss-120b',
      timeoutMs: env.AI_REQUEST_TIMEOUT_MS,
      maxRetries: env.AI_MAX_RETRIES,
    }),
    new OpenAICompatibleProvider({
      name: 'openrouter',
      apiKey: env.OPENROUTER_API_KEY,
      baseUrl: env.OPENROUTER_BASE_URL,
      defaultModel: env.OPENROUTER_DEFAULT_MODEL || fallbackModel || 'nvidia/nemotron-3.5-super-vl:free',
      timeoutMs: env.AI_REQUEST_TIMEOUT_MS,
      maxRetries: env.AI_MAX_RETRIES,
      extraHeaders: openRouterHeaders,
    }),
    new GeminiNativeProvider({
      apiKey: env.GEMINI_API_KEY,
      baseUrl: env.GEMINI_BASE_URL,
      defaultModel: env.GEMINI_DEFAULT_MODEL || fallbackModel || 'gemini-3.5-flash-lite',
      timeoutMs: env.AI_REQUEST_TIMEOUT_MS,
      maxRetries: env.AI_MAX_RETRIES,
    }),
    new OpenAICompatibleProvider({
      name: 'dashscope',
      apiKey: env.DASHSCOPE_API_KEY,
      baseUrl: env.DASHSCOPE_BASE_URL,
      defaultModel: env.DASHSCOPE_DEFAULT_MODEL || fallbackModel || 'qwen4-max',
      timeoutMs: env.AI_REQUEST_TIMEOUT_MS,
      maxRetries: env.AI_MAX_RETRIES,
    }),
    new OpenAICompatibleProvider({
      name: 'nvidia',
      apiKey: env.NVIDIA_API_KEY,
      baseUrl: env.NVIDIA_BASE_URL,
      defaultModel: env.NVIDIA_DEFAULT_MODEL || fallbackModel || 'nvidia/nemotron-3.5-super-vl-120b-a12b',
      timeoutMs: env.AI_REQUEST_TIMEOUT_MS,
      maxRetries: env.AI_MAX_RETRIES,
    }),
    new OpenAICompatibleProvider({
      name: 'cloudflare',
      apiKey: env.CLOUDFLARE_API_TOKEN,
      baseUrl: cloudflareBaseUrl,
      defaultModel: env.CLOUDFLARE_AI_DEFAULT_MODEL || fallbackModel || '@cf/aisingapore/gemma-sea-lion-v4-27b-it',
      timeoutMs: env.AI_REQUEST_TIMEOUT_MS,
      maxRetries: env.AI_MAX_RETRIES,
    }),
    new OpenAICompatibleProvider({
      name: 'opencode',
      apiKey: env.OPENCODE_ZEN_API_KEY,
      baseUrl: env.OPENCODE_BASE_URL,
      defaultModel: env.OPENCODE_DEFAULT_MODEL || fallbackModel,
      timeoutMs: env.AI_REQUEST_TIMEOUT_MS,
      maxRetries: env.AI_MAX_RETRIES,
    }),
    new OpenAICompatibleProvider({
      name: 'vercel',
      apiKey: env.VERCEL_AI_GATEWAY_API_KEY,
      baseUrl: env.VERCEL_AI_GATEWAY_BASE_URL,
      defaultModel: env.VERCEL_DEFAULT_MODEL || fallbackModel || 'nvidia/nemotron-3.5-lightning-free',
      timeoutMs: env.AI_REQUEST_TIMEOUT_MS,
      maxRetries: env.AI_MAX_RETRIES,
    }),
  ];

  return new DefaultAIRouter({
    enabled: env.AI_ENABLED,
    providers,
    fallbackOrder: env.AI_FALLBACK_ORDER,
    ...(env.AI_DEFAULT_PROVIDER ? { defaultProvider: env.AI_DEFAULT_PROVIDER } : {}),
    logger,
  });
}
