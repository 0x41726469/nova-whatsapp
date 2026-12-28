export type AIErrorCode =
  | 'timeout'
  | 'auth'
  | 'rate_limit'
  | 'upstream'
  | 'invalid_response'
  | 'not_configured';

export class AIError extends Error {
  readonly code: AIErrorCode;
  readonly provider: string | undefined;
  readonly statusCode: number | undefined;
  readonly retryable: boolean;

  constructor(
    code: AIErrorCode,
    message: string,
    options: {
      provider?: string;
      statusCode?: number;
      retryable?: boolean;
      cause?: unknown;
    } = {},
  ) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'AIError';
    this.code = code;
    this.provider = options.provider;
    this.statusCode = options.statusCode;
    this.retryable =
      options.retryable ?? (code === 'timeout' || code === 'rate_limit' || code === 'upstream');
  }
}

export type AIMessageRole = 'system' | 'user' | 'assistant';

export interface AIMessage {
  role: AIMessageRole;
  content: string;
}

export interface AIRequest {
  model?: string;
  systemPrompt?: string;
  messages: AIMessage[];
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
  noFallback?: boolean;
}

export interface AIUsage {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
}

export interface AIResponse {
  text: string;
  provider: string;
  model: string;
  usage?: AIUsage;
  finishReason?: string;
}

export interface AIModelInfo {
  id: string;
  name?: string;
  provider: string;
}

export interface AIProvider {
  readonly name: string;
  readonly defaultModel: string;
  isConfigured(): boolean;
  generate(request: AIRequest): Promise<AIResponse>;
  listModels(): Promise<AIModelInfo[]>;
}

export interface AIRouter {
  isEnabled(): boolean;
  listConfiguredProviders(): string[];
  getDefaultTarget(): { provider: string; model: string } | null;
  getProviderDefaultModel?(providerName: string): string | null;
  resolveTarget(modelSpec?: string): { provider: string; model: string };
  generate(request: AIRequest): Promise<AIResponse>;
  listModels(providerName?: string): Promise<AIModelInfo[]>;
}

export interface ParsedModelSpec {
  provider?: string;
  model: string;
}

/**
 * Parses `provider:model` (or `provider/model` when prefix is a known provider)
 * while preserving model tags like `author/model:free` when the prefix is not a known provider.
 */
export function parseModelSpec(
  spec: string,
  knownProviders?: ReadonlySet<string>,
): ParsedModelSpec {
  const trimmed = spec.trim();
  const colonIndex = trimmed.indexOf(':');
  if (colonIndex > 0) {
    const prefix = trimmed.slice(0, colonIndex).trim().toLowerCase();
    const remainder = trimmed.slice(colonIndex + 1).trim();
    if (!knownProviders || knownProviders.has(prefix)) {
      return {
        provider: prefix,
        model: remainder,
      };
    }
  }

  const slashIndex = trimmed.indexOf('/');
  if (slashIndex > 0 && knownProviders) {
    const prefix = trimmed.slice(0, slashIndex).trim().toLowerCase();
    const remainder = trimmed.slice(slashIndex + 1).trim();
    if (knownProviders.has(prefix)) {
      return {
        provider: prefix,
        model: remainder,
      };
    }
  }

  return { model: trimmed };
}
