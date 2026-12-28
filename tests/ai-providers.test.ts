import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DefaultAIRouter } from '../src/adapters/ai/ai-router.js';
import { GeminiNativeProvider } from '../src/adapters/ai/gemini-native-provider.js';
import { OpenAICompatibleProvider } from '../src/adapters/ai/openai-compatible-provider.js';
import { loadEnvConfig } from '../src/config/env.js';
import { AIError, parseModelSpec, type AIProvider } from '../src/core/ai.js';
import type { AppLogger } from '../src/utils/logger.js';

function createNoopAppLogger(): AppLogger {
  const noop = {
    info() {},
    warn() {},
    error() {},
    debug() {},
    fatal() {},
    trace() {},
    silent() {},
    child() {
      return noop;
    },
  };
  return noop as unknown as AppLogger;
}

describe('Phase 4 — AI Providers & Router', () => {
  it('validates AI env fail-fast when AI_ENABLED=true without keys', () => {
    const disabled = loadEnvConfig({ AI_ENABLED: 'false' });
    assert.equal(disabled.AI_ENABLED, false);

    assert.throws(() => loadEnvConfig({ AI_ENABLED: 'true' }), /AI_ENABLED/);

    const enabled = loadEnvConfig({
      AI_ENABLED: 'true',
      GROQ_API_KEY: 'gsk_test_123',
      GROQ_DEFAULT_MODEL: 'llama-3.3-70b-versatile',
    });
    assert.equal(enabled.AI_ENABLED, true);
  });

  it('parses provider:model specs without breaking :free model tags', () => {
    const known = new Set(['groq', 'openrouter', 'gemini']);
    assert.deepEqual(parseModelSpec('openrouter:meta-llama/llama-3:free', known), {
      provider: 'openrouter',
      model: 'meta-llama/llama-3:free',
    });
    assert.deepEqual(parseModelSpec('meta-llama/llama-3:free', known), {
      model: 'meta-llama/llama-3:free',
    });
  });

  it('OpenAICompatibleProvider sends Groq-safe payload and parses response', async () => {
    let capturedBody: Record<string, unknown> | null = null;
    let capturedHeaders: Record<string, string> = {};

    const mockFetch: typeof fetch = async (_url, init) => {
      capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
      return new Response(
        JSON.stringify({
          model: 'llama-3.3-70b-versatile',
          choices: [{ message: { content: 'Hello from Groq!' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    const provider = new OpenAICompatibleProvider({
      name: 'groq',
      apiKey: 'gsk_test',
      baseUrl: 'https://api.groq.com/openai/v1',
      defaultModel: 'llama-3.3-70b-versatile',
      fetchImpl: mockFetch,
    });

    const res = await provider.generate({
      systemPrompt: 'Be concise.',
      messages: [{ role: 'user', content: 'Hi' }],
    });

    assert.equal(res.text, 'Hello from Groq!');
    assert.equal(res.provider, 'groq');
    assert.equal(res.usage?.totalTokens, 15);
    assert.equal(capturedHeaders.Authorization, 'Bearer gsk_test');

    // Ensure Groq-incompatible fields are absent
    assert.equal('logprobs' in (capturedBody ?? {}), false);
    assert.equal('logit_bias' in (capturedBody ?? {}), false);
    assert.equal('top_logprobs' in (capturedBody ?? {}), false);
    const msgs = (capturedBody?.messages ?? []) as Array<Record<string, unknown>>;
    assert.equal(msgs.every((m) => !('name' in m)), true);
  });

  it('OpenAICompatibleProvider retries transient 429/5xx but does not retry 400/401', async () => {
    let calls = 0;
    const retryThenSuccess: typeof fetch = async () => {
      calls += 1;
      if (calls === 1) {
        return new Response('rate limited', { status: 429 });
      }
      return new Response(
        JSON.stringify({ choices: [{ message: { content: 'Recovered' } }] }),
        { status: 200 },
      );
    };

    const provider = new OpenAICompatibleProvider({
      name: 'openrouter',
      apiKey: 'or_test',
      baseUrl: 'https://openrouter.ai/api/v1',
      defaultModel: 'model-a',
      maxRetries: 1,
      fetchImpl: retryThenSuccess,
    });

    const ok = await provider.generate({ messages: [{ role: 'user', content: 'test' }] });
    assert.equal(ok.text, 'Recovered');
    assert.equal(calls, 2);

    let authCalls = 0;
    const authFailProvider = new OpenAICompatibleProvider({
      name: 'openrouter',
      apiKey: 'bad_key',
      baseUrl: 'https://openrouter.ai/api/v1',
      defaultModel: 'model-a',
      maxRetries: 2,
      fetchImpl: async () => {
        authCalls += 1;
        return new Response('unauthorized', { status: 401 });
      },
    });

    await assert.rejects(
      () => authFailProvider.generate({ messages: [{ role: 'user', content: 'test' }] }),
      (err: unknown) => err instanceof AIError && err.code === 'auth',
    );
    assert.equal(authCalls, 1);
  });

  it('OpenAICompatibleProvider handles timeout and invalid JSON/schema and graceful listModels', async () => {
    const timeoutProvider = new OpenAICompatibleProvider({
      name: 'groq',
      apiKey: 'k',
      baseUrl: 'https://example.com/v1',
      defaultModel: 'm',
      maxRetries: 0,
      fetchImpl: async () => {
        const err = new Error('timed out');
        err.name = 'TimeoutError';
        throw err;
      },
    });

    await assert.rejects(
      () => timeoutProvider.generate({ messages: [{ role: 'user', content: 'hi' }] }),
      (err: unknown) => err instanceof AIError && err.code === 'timeout',
    );

    const invalidSchemaProvider = new OpenAICompatibleProvider({
      name: 'cloudflare',
      apiKey: 'k',
      baseUrl: 'https://example.com/v1',
      defaultModel: 'm',
      maxRetries: 0,
      fetchImpl: async (_url, init) => {
        if (init?.method === 'GET') {
          return new Response('not found', { status: 404 });
        }
        return new Response(JSON.stringify({ unexpected: true }), { status: 200 });
      },
    });

    await assert.rejects(
      () => invalidSchemaProvider.generate({ messages: [{ role: 'user', content: 'hi' }] }),
      (err: unknown) => err instanceof AIError && err.code === 'invalid_response',
    );
    assert.deepEqual(await invalidSchemaProvider.listModels(), []);
  });

  it('GeminiNativeProvider uses x-goog-api-key header (not Bearer or ?key=) and parses candidates', async () => {
    let capturedUrl = '';
    let capturedHeaders: Record<string, string> = {};
    let capturedBody: Record<string, unknown> = {};

    const provider = new GeminiNativeProvider({
      apiKey: 'AQ.test_gemini_key',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      defaultModel: 'gemini-2.5-flash',
      fetchImpl: async (url, init) => {
        capturedUrl = String(url);
        capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
        capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: { parts: [{ text: 'Hello from Gemini!' }] },
                finishReason: 'STOP',
              },
            ],
            usageMetadata: {
              promptTokenCount: 12,
              candidatesTokenCount: 8,
              totalTokenCount: 20,
            },
          }),
          { status: 200 },
        );
      },
    });

    const res = await provider.generate({
      systemPrompt: 'System rule',
      messages: [
        { role: 'user', content: 'Hi' },
        { role: 'assistant', content: 'Hello!' },
        { role: 'user', content: 'How are you?' },
      ],
    });

    assert.equal(res.text, 'Hello from Gemini!');
    assert.equal(res.provider, 'gemini');
    assert.equal(res.usage?.totalTokens, 20);
    assert.equal(capturedUrl.includes('?key='), false);
    assert.equal(capturedHeaders['x-goog-api-key'], 'AQ.test_gemini_key');
    assert.equal('Authorization' in capturedHeaders, false);
    assert.ok('systemInstruction' in capturedBody);
  });

  it('DefaultAIRouter falls back to next configured provider on transient error', async () => {
    const failingPrimary: AIProvider = {
      name: 'groq',
      defaultModel: 'groq-model',
      isConfigured: () => true,
      async generate() {
        throw new AIError('rate_limit', '429 from groq', { provider: 'groq', statusCode: 429 });
      },
      async listModels() {
        return [];
      },
    };

    const healthyFallback: AIProvider = {
      name: 'gemini',
      defaultModel: 'gemini-2.5-flash',
      isConfigured: () => true,
      async generate(req) {
        return {
          text: `Answered with ${req.model}`,
          provider: 'gemini',
          model: req.model ?? 'gemini-2.5-flash',
        };
      },
      async listModels() {
        return [];
      },
    };

    const router = new DefaultAIRouter({
      enabled: true,
      providers: [failingPrimary, healthyFallback],
      fallbackOrder: ['groq', 'gemini'],
      logger: createNoopAppLogger(),
    });

    const res = await router.generate({ messages: [{ role: 'user', content: 'Hello' }] });
    assert.equal(res.provider, 'gemini');
    assert.equal(res.model, 'gemini-2.5-flash');
    assert.equal(res.text, 'Answered with gemini-2.5-flash');
  });
});
