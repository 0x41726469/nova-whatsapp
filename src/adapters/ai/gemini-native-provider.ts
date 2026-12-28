import { z } from 'zod';
import { AIError, type AIModelInfo, type AIProvider, type AIRequest, type AIResponse } from '../../core/ai.js';

const geminiGenerateResponseSchema = z.object({
  candidates: z
    .array(
      z.object({
        content: z
          .object({
            parts: z.array(
              z.object({
                text: z.string().optional(),
              }),
            ),
          })
          .optional(),
        finishReason: z.string().optional(),
      }),
    )
    .min(1),
  usageMetadata: z
    .object({
      promptTokenCount: z.number().int().nonnegative().optional(),
      candidatesTokenCount: z.number().int().nonnegative().optional(),
      totalTokenCount: z.number().int().nonnegative().optional(),
    })
    .optional(),
});

const geminiModelsResponseSchema = z.object({
  models: z.array(
    z.object({
      name: z.string().min(1),
      displayName: z.string().optional(),
    }),
  ),
});

export interface GeminiNativeProviderOptions {
  apiKey: string;
  baseUrl: string;
  defaultModel: string;
  timeoutMs?: number;
  maxRetries?: number;
  fetchImpl?: typeof fetch;
}

function isTimeoutOrAbortError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  return error.name === 'TimeoutError' || error.name === 'AbortError';
}

function classifyGeminiHttpError(status: number, bodyText: string): AIError {
  const snippet = bodyText.slice(0, 200);
  if (status === 401 || status === 403) {
    return new AIError('auth', `gemini authentication failed (${status})`, {
      provider: 'gemini',
      statusCode: status,
      retryable: false,
    });
  }
  if (status === 429) {
    return new AIError('rate_limit', 'gemini rate limit exceeded (429)', {
      provider: 'gemini',
      statusCode: status,
      retryable: true,
    });
  }
  if (status === 400 || status === 404 || status === 422) {
    return new AIError('invalid_response', `gemini rejected request (${status}): ${snippet}`, {
      provider: 'gemini',
      statusCode: status,
      retryable: false,
    });
  }
  return new AIError('upstream', `gemini upstream error (${status}): ${snippet}`, {
    provider: 'gemini',
    statusCode: status,
    retryable: status >= 500,
  });
}

async function sleepWithJitter(attempt: number): Promise<void> {
  const baseMs = 300 * 2 ** attempt;
  const jitterMs = Math.floor(Math.random() * 200);
  await new Promise((resolve) => setTimeout(resolve, baseMs + jitterMs));
}

export class GeminiNativeProvider implements AIProvider {
  readonly name = 'gemini';
  readonly defaultModel: string;
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: GeminiNativeProviderOptions) {
    this.apiKey = options.apiKey.trim();
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.defaultModel = options.defaultModel.trim();
    this.timeoutMs = options.timeoutMs ?? 30000;
    this.maxRetries = options.maxRetries ?? 1;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
  }

  isConfigured(): boolean {
    return this.apiKey.length > 0 && this.baseUrl.length > 0;
  }

  async generate(request: AIRequest): Promise<AIResponse> {
    if (!this.isConfigured()) {
      throw new AIError('not_configured', 'Provider "gemini" is not configured', {
        provider: 'gemini',
        retryable: false,
      });
    }

    const model = (request.model ?? this.defaultModel).trim().replace(/^models\//, '');
    if (!model) {
      throw new AIError(
        'not_configured',
        'No model specified for "gemini" and no default model is configured',
        {
          provider: 'gemini',
          retryable: false,
        },
      );
    }

    const systemParts: string[] = [];
    if (request.systemPrompt?.trim()) {
      systemParts.push(request.systemPrompt.trim());
    }

    const contents: Array<{ role: 'user' | 'model'; parts: Array<{ text: string }> }> = [];
    for (const msg of request.messages) {
      if (msg.role === 'system') {
        if (msg.content.trim()) {
          systemParts.push(msg.content.trim());
        }
        continue;
      }
      contents.push({
        role: msg.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: msg.content }],
      });
    }

    const payload: Record<string, unknown> = {
      contents,
      ...(systemParts.length > 0
        ? {
            systemInstruction: {
              parts: [{ text: systemParts.join('\n\n') }],
            },
          }
        : {}),
      ...(request.temperature !== undefined || request.maxTokens !== undefined
        ? {
            generationConfig: {
              ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
              ...(request.maxTokens !== undefined ? { maxOutputTokens: request.maxTokens } : {}),
            },
          }
        : {}),
    };

    const timeoutMs = request.timeoutMs ?? this.timeoutMs;
    const url = `${this.baseUrl}/models/${encodeURIComponent(model)}:generateContent`;
    let lastError: AIError | null = null;

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      try {
        const response = await this.fetchImpl(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': this.apiKey,
          },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(timeoutMs),
        });

        if (!response.ok) {
          const bodyText = await response.text().catch(() => '');
          throw classifyGeminiHttpError(response.status, bodyText);
        }

        const rawJson: unknown = await response.json();
        const parsed = geminiGenerateResponseSchema.safeParse(rawJson);
        if (!parsed.success) {
          throw new AIError('invalid_response', 'gemini returned an invalid response shape', {
            provider: 'gemini',
            retryable: false,
          });
        }

        const candidate = parsed.data.candidates[0];
        const parts = candidate?.content?.parts ?? [];
        const text = parts
          .map((p) => p.text ?? '')
          .join('')
          .trim();

        if (!text) {
          throw new AIError('invalid_response', 'gemini returned an empty candidate message', {
            provider: 'gemini',
            retryable: false,
          });
        }

        const usage = parsed.data.usageMetadata;
        return {
          text,
          provider: 'gemini',
          model,
          ...(candidate?.finishReason ? { finishReason: candidate.finishReason } : {}),
          ...(usage
            ? {
                usage: {
                  ...(usage.promptTokenCount !== undefined
                    ? { promptTokens: usage.promptTokenCount }
                    : {}),
                  ...(usage.candidatesTokenCount !== undefined
                    ? { completionTokens: usage.candidatesTokenCount }
                    : {}),
                  ...(usage.totalTokenCount !== undefined
                    ? { totalTokens: usage.totalTokenCount }
                    : {}),
                },
              }
            : {}),
        };
      } catch (error) {
        const aiError =
          error instanceof AIError
            ? error
            : isTimeoutOrAbortError(error)
              ? new AIError('timeout', `gemini request timed out after ${timeoutMs}ms`, {
                  provider: 'gemini',
                  retryable: true,
                  cause: error,
                })
              : new AIError(
                  'upstream',
                  `gemini network error: ${error instanceof Error ? error.message : String(error)}`,
                  {
                    provider: 'gemini',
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

    throw lastError ?? new AIError('upstream', 'gemini request failed', { provider: 'gemini' });
  }

  async listModels(): Promise<AIModelInfo[]> {
    if (!this.isConfigured()) {
      return [];
    }

    try {
      const response = await this.fetchImpl(`${this.baseUrl}/models`, {
        method: 'GET',
        headers: {
          'x-goog-api-key': this.apiKey,
        },
        signal: AbortSignal.timeout(this.timeoutMs),
      });

      if (!response.ok) {
        return [];
      }

      const rawJson: unknown = await response.json();
      const parsed = geminiModelsResponseSchema.safeParse(rawJson);
      if (!parsed.success) {
        return [];
      }

      return parsed.data.models.map((item) => ({
        id: item.name.replace(/^models\//, ''),
        provider: 'gemini',
        ...(item.displayName ? { name: item.displayName } : {}),
      }));
    } catch {
      return [];
    }
  }
}
