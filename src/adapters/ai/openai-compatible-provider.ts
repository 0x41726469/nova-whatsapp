import { z } from 'zod';
import { AIError, type AIModelInfo, type AIProvider, type AIRequest, type AIResponse } from '../../core/ai.js';

const contentPartSchema = z.object({
  type: z.string().optional(),
  text: z.string().optional(),
});

const chatCompletionResponseSchema = z.object({
  model: z.string().optional(),
  choices: z
    .array(
      z.object({
        message: z.object({
          content: z.union([z.string(), z.array(contentPartSchema), z.null()]).optional(),
        }),
        finish_reason: z.string().nullable().optional(),
      }),
    )
    .min(1),
  usage: z
    .object({
      prompt_tokens: z.number().int().nonnegative().optional(),
      completion_tokens: z.number().int().nonnegative().optional(),
      total_tokens: z.number().int().nonnegative().optional(),
    })
    .optional(),
});

const modelsListResponseSchema = z.object({
  data: z.array(
    z.object({
      id: z.string().min(1),
      name: z.string().optional(),
    }),
  ),
});

export interface OpenAICompatibleProviderOptions {
  name: string;
  apiKey: string;
  baseUrl: string;
  defaultModel: string;
  timeoutMs?: number;
  maxRetries?: number;
  extraHeaders?: Record<string, string>;
  fetchImpl?: typeof fetch;
}

function isTimeoutOrAbortError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  return error.name === 'TimeoutError' || error.name === 'AbortError';
}

function classifyHttpError(provider: string, status: number, bodyText: string): AIError {
  const snippet = bodyText.slice(0, 200);
  if (status === 401 || status === 403) {
    return new AIError('auth', `${provider} authentication failed (${status})`, {
      provider,
      statusCode: status,
      retryable: false,
    });
  }
  if (status === 429) {
    return new AIError('rate_limit', `${provider} rate limit exceeded (429)`, {
      provider,
      statusCode: status,
      retryable: true,
    });
  }
  if (status === 400 || status === 404 || status === 422) {
    return new AIError('invalid_response', `${provider} rejected request (${status}): ${snippet}`, {
      provider,
      statusCode: status,
      retryable: false,
    });
  }
  return new AIError('upstream', `${provider} upstream error (${status}): ${snippet}`, {
    provider,
    statusCode: status,
    retryable: status >= 500,
  });
}

async function sleepWithJitter(attempt: number): Promise<void> {
  const baseMs = 300 * 2 ** attempt;
  const jitterMs = Math.floor(Math.random() * 200);
  await new Promise((resolve) => setTimeout(resolve, baseMs + jitterMs));
}

export class OpenAICompatibleProvider implements AIProvider {
  readonly name: string;
  readonly defaultModel: string;
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly extraHeaders: Record<string, string>;
  private readonly fetchImpl: typeof fetch;

  constructor(options: OpenAICompatibleProviderOptions) {
    this.name = options.name.toLowerCase();
    this.apiKey = options.apiKey.trim();
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.defaultModel = options.defaultModel.trim();
    this.timeoutMs = options.timeoutMs ?? 30000;
    this.maxRetries = options.maxRetries ?? 1;
    this.extraHeaders = options.extraHeaders ?? {};
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
  }

  isConfigured(): boolean {
    return this.apiKey.length > 0 && this.baseUrl.length > 0;
  }

  async generate(request: AIRequest): Promise<AIResponse> {
    if (!this.isConfigured()) {
      throw new AIError('not_configured', `Provider "${this.name}" is not configured`, {
        provider: this.name,
        retryable: false,
      });
    }

    const model = (request.model ?? this.defaultModel).trim();
    if (!model) {
      throw new AIError(
        'not_configured',
        `No model specified for "${this.name}" and no default model is configured`,
        {
          provider: this.name,
          retryable: false,
        },
      );
    }

    const messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = [];
    if (request.systemPrompt?.trim()) {
      messages.push({ role: 'system', content: request.systemPrompt.trim() });
    }
    for (const msg of request.messages) {
      messages.push({ role: msg.role, content: msg.content });
    }

    const payload: Record<string, unknown> = {
      model,
      messages,
      ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
      ...(request.maxTokens !== undefined ? { max_tokens: request.maxTokens } : {}),
    };

    const timeoutMs = request.timeoutMs ?? this.timeoutMs;
    let lastError: AIError | null = null;

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      try {
        const response = await this.fetchImpl(`${this.baseUrl}/chat/completions`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${this.apiKey}`,
            ...this.extraHeaders,
          },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(timeoutMs),
        });

        if (!response.ok) {
          const bodyText = await response.text().catch(() => '');
          throw classifyHttpError(this.name, response.status, bodyText);
        }

        const rawJson: unknown = await response.json();
        const parsed = chatCompletionResponseSchema.safeParse(rawJson);
        if (!parsed.success) {
          throw new AIError('invalid_response', `${this.name} returned an invalid response shape`, {
            provider: this.name,
            retryable: false,
          });
        }

        const firstChoice = parsed.data.choices[0];
        const rawContent = firstChoice?.message.content;
        let text = '';
        if (typeof rawContent === 'string') {
          text = rawContent;
        } else if (Array.isArray(rawContent)) {
          text = rawContent.map((part) => part.text ?? '').join('');
        }

        if (!text.trim()) {
          throw new AIError('invalid_response', `${this.name} returned an empty message`, {
            provider: this.name,
            retryable: false,
          });
        }

        const usage = parsed.data.usage;
        return {
          text: text.trim(),
          provider: this.name,
          model: parsed.data.model ?? model,
          ...(firstChoice?.finish_reason ? { finishReason: firstChoice.finish_reason } : {}),
          ...(usage
            ? {
                usage: {
                  ...(usage.prompt_tokens !== undefined ? { promptTokens: usage.prompt_tokens } : {}),
                  ...(usage.completion_tokens !== undefined
                    ? { completionTokens: usage.completion_tokens }
                    : {}),
                  ...(usage.total_tokens !== undefined ? { totalTokens: usage.total_tokens } : {}),
                },
              }
            : {}),
        };
      } catch (error) {
        const aiError =
          error instanceof AIError
            ? error
            : isTimeoutOrAbortError(error)
              ? new AIError('timeout', `${this.name} request timed out after ${timeoutMs}ms`, {
                  provider: this.name,
                  retryable: true,
                  cause: error,
                })
              : new AIError(
                  'upstream',
                  `${this.name} network error: ${error instanceof Error ? error.message : String(error)}`,
                  {
                    provider: this.name,
                    retryable: true,
                    cause: error,
                  },
                );

        lastError = aiError;
        if (!aiError.retryable || attempt >= this.maxRetries) {
          throw aiError;
        }
        await sleepWithJitter(attempt);
      }
    }

    throw lastError ?? new AIError('upstream', `${this.name} request failed`, { provider: this.name });
  }

  async listModels(): Promise<AIModelInfo[]> {
    if (!this.isConfigured()) {
      return [];
    }

    try {
      const response = await this.fetchImpl(`${this.baseUrl}/models`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          ...this.extraHeaders,
        },
        signal: AbortSignal.timeout(this.timeoutMs),
      });

      if (!response.ok) {
        return [];
      }

      const rawJson: unknown = await response.json();
      const parsed = modelsListResponseSchema.safeParse(rawJson);
      if (!parsed.success) {
        return [];
      }

      return parsed.data.data.map((item) => ({
        id: item.id,
        provider: this.name,
        ...(item.name ? { name: item.name } : {}),
      }));
    } catch {
      return [];
    }
  }
}
