import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { AIRouter } from '../src/core/ai.js';
import { CommandRegistry } from '../src/core/command-registry.js';
import { createInMemoryRepositories } from '../src/core/memory-repositories.js';
import { MessageHandler } from '../src/core/message-handler.js';
import { OwnerAuthService } from '../src/core/owner-auth.js';
import { PluginManager } from '../src/core/plugin-manager.js';
import type { CommandLogger, MessagingGateway, NormalizedMessage } from '../src/core/types.js';
import { aiPlugin, splitMessageChunks } from '../src/plugins/ai/index.js';

function createNoopLogger(): CommandLogger {
  return {
    info() {},
    warn() {},
    error() {},
    debug() {},
    child() {
      return this;
    },
  };
}

function makeMessage(text: string, senderId = '628111111111@s.whatsapp.net'): NormalizedMessage {
  return {
    id: `msg-${Math.random().toString(36).slice(2)}`,
    chatId: senderId,
    senderId,
    senderPhoneNumber: senderId.split('@')[0] ?? null,
    senderLid: null,
    senderName: 'Tester',
    text,
    isGroup: false,
    isFromMe: false,
    timestamp: Date.now(),
  };
}

describe('Phase 4 — AI Plugin & Memory', () => {
  it('splits long messages into chunks <= maxLength on newline/word boundaries', () => {
    const longText = Array.from({ length: 120 }, (_, i) => `Line ${i}: hello world from NOVA`).join('\n');
    const chunks = splitMessageChunks(longText, 380);
    assert.ok(chunks.length > 1);
    for (const chunk of chunks) {
      assert.ok(chunk.length <= 380);
    }
  });

  it('truncates conversation history to AI_MAX_HISTORY_MESSAGES and resets on !reset', async () => {
    const repos = createInMemoryRepositories();
    const sentReplies: string[] = [];
    const typingEvents: boolean[] = [];
    let observedHistoryLengths: number[] = [];

    const mockRouter: AIRouter = {
      isEnabled: () => true,
      listConfiguredProviders: () => ['groq'],
      getDefaultTarget: () => ({ provider: 'groq', model: 'llama-test' }),
      resolveTarget: (spec) => ({ provider: 'groq', model: spec?.replace('groq:', '') || 'llama-test' }),
      async generate(req) {
        observedHistoryLengths.push(req.messages.length);
        return {
          text: 'AI reply',
          provider: 'groq',
          model: req.model ?? 'llama-test',
        };
      },
      async listModels() {
        return [{ id: 'llama-test', provider: 'groq' }];
      },
    };

    const gateway: MessagingGateway = {
      async start() {},
      async stop() {},
      async sendText(_chatId, text) {
        sentReplies.push(text);
        return 'sent-1';
      },
      async sendTyping(_chatId, isTyping) {
        typingEvents.push(isTyping);
      },
      onMessage() {},
      getStatus: () => ({
        connection: 'open',
        connectedAt: new Date(),
        reconnectAttempts: 0,
        botJid: 'bot@s.whatsapp.net',
      }),
    };

    const registry = new CommandRegistry();
    const pluginManager = new PluginManager({ registry, logger: createNoopLogger() });
    pluginManager.register(aiPlugin);
    await pluginManager.initializeAll();

    const handler = new MessageHandler({
      prefix: '!',
      botName: 'NOVA',
      startedAt: new Date(),
      allowSelfMessages: false,
      dedupCacheSize: 100,
      gateway,
      ownerAuth: new OwnerAuthService({ ownerNumbers: [], ownerLids: [] }),
      registry,
      userRepository: repos.users,
      usageLogRepository: repos.usageLogs,
      userPreferenceRepository: repos.userPreferences,
      conversationRepository: repos.conversations,
      aiRouter: mockRouter,
      aiMaxHistoryMessages: 2, // Keep only last 2 messages + current prompt = max 3
      logger: createNoopLogger(),
    });

    await handler.handle(makeMessage('!ai first'));
    await handler.handle(makeMessage('!ai second'));
    await handler.handle(makeMessage('!ai third'));

    assert.deepEqual(observedHistoryLengths, [1, 3, 3]);
    assert.match(sentReplies[0] ?? '', /\[groq\/llama-test\]/);
    assert.deepEqual(typingEvents, [true, false, true, false, true, false]);

    // Test !model set and !reset
    await handler.handle(makeMessage('!model set groq:custom-model'));
    assert.match(sentReplies[3] ?? '', /groq:custom-model/);

    await handler.handle(makeMessage('!reset'));
    assert.match(sentReplies[4] ?? '', /cleared/i);

    await handler.handle(makeMessage('!ai after reset'));
    assert.equal(observedHistoryLengths[3], 1);
  });

  it('prevents concurrent !ai requests from the same sender', async () => {
    const repos = createInMemoryRepositories();
    const sentReplies: string[] = [];
    let releaseFirst!: () => void;
    const firstBlocked = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    const slowRouter: AIRouter = {
      isEnabled: () => true,
      listConfiguredProviders: () => ['groq'],
      getDefaultTarget: () => ({ provider: 'groq', model: 'llama-test' }),
      resolveTarget: () => ({ provider: 'groq', model: 'llama-test' }),
      async generate() {
        await firstBlocked;
        return { text: 'done', provider: 'groq', model: 'llama-test' };
      },
      async listModels() {
        return [];
      },
    };

    const registry = new CommandRegistry();
    const pluginManager = new PluginManager({ registry, logger: createNoopLogger() });
    pluginManager.register(aiPlugin);
    await pluginManager.initializeAll();

    const handler = new MessageHandler({
      prefix: '!',
      botName: 'NOVA',
      startedAt: new Date(),
      allowSelfMessages: false,
      dedupCacheSize: 100,
      gateway: {
        async start() {},
        async stop() {},
        async sendText(_chatId, text) {
          sentReplies.push(text);
          return 'sent';
        },
        onMessage() {},
        getStatus: () => ({
          connection: 'open',
          connectedAt: new Date(),
          reconnectAttempts: 0,
          botJid: 'bot@s.whatsapp.net',
        }),
      },
      ownerAuth: new OwnerAuthService({ ownerNumbers: [], ownerLids: [] }),
      registry,
      userRepository: repos.users,
      conversationRepository: repos.conversations,
      aiRouter: slowRouter,
      logger: createNoopLogger(),
    });

    const p1 = handler.handle(makeMessage('!ai first', '628555@s.whatsapp.net'));
    const p2 = handler.handle(makeMessage('!ai second', '628555@s.whatsapp.net'));
    await p2;
    releaseFirst();
    await p1;

    assert.equal(sentReplies.some((r) => /previous AI request/i.test(r)), true);
    assert.equal(sentReplies.some((r) => r.startsWith('done')), true);
  });
});
