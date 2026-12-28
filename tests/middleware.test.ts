import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CommandRegistry } from '../src/core/command-registry.js';
import { MessageHandler } from '../src/core/message-handler.js';
import { OwnerAuthService } from '../src/core/owner-auth.js';
import type {
  CommandLogger,
  MessagingGateway,
  NormalizedMessage,
} from '../src/core/types.js';
import {
  createCooldownMiddleware,
  loggingMiddleware,
  permissionMiddleware,
} from '../src/middleware/builtin.js';

function createNoopLogger(): CommandLogger {
  return {
    info() {},
    warn() {},
    error() {},
    debug() {},
  };
}

function createMockGateway(sentReplies: string[]): MessagingGateway {
  return {
    async start() {},
    async stop() {},
    async sendText(_chatId, text) {
      sentReplies.push(text);
      return 'sent-1';
    },
    onMessage() {},
    getStatus() {
      return {
        connection: 'open',
        connectedAt: new Date(),
        reconnectAttempts: 0,
        botJid: 'bot@s.whatsapp.net',
      };
    },
  };
}

function makeMessage(overrides: Partial<NormalizedMessage> = {}): NormalizedMessage {
  return {
    id: `msg-${Math.random().toString(36).slice(2)}`,
    chatId: '628111111111@s.whatsapp.net',
    senderId: '628111111111@s.whatsapp.net',
    senderPhoneNumber: '628111111111',
    senderLid: null,
    senderName: 'Tester',
    text: '!ping',
    isGroup: false,
    isFromMe: false,
    timestamp: Date.now(),
    ...overrides,
  };
}

describe('Middleware pipeline & MessageHandler', () => {
  it('enforces cooldown for non-owners and bypasses for owners', async () => {
    let fakeNow = 10_000;
    const replies: string[] = [];
    const registry = new CommandRegistry();
    registry.register(
      {
        name: 'ping',
        description: 'ping',
        permission: 'public',
        cooldownMs: 5000,
        async execute(ctx) {
          await ctx.reply('pong');
        },
      },
      'core',
    );

    const handler = new MessageHandler({
      prefix: '!',
      botName: 'NOVA',
      startedAt: new Date(),
      allowSelfMessages: false,
      dedupCacheSize: 50,
      gateway: createMockGateway(replies),
      ownerAuth: new OwnerAuthService({ ownerNumbers: ['628999999999'], ownerLids: [] }),
      registry,
      middlewares: [
        loggingMiddleware,
        createCooldownMiddleware({ defaultCooldownMs: 1000, now: () => fakeNow }),
        permissionMiddleware,
      ],
      logger: createNoopLogger(),
    });

    await handler.handle(makeMessage({ text: '!ping' }));
    await handler.handle(makeMessage({ text: '!ping' }));
    fakeNow += 6000;
    await handler.handle(makeMessage({ text: '!ping' }));

    assert.equal(replies[0], 'pong');
    assert.match(replies[1] ?? '', /Please wait 5s/);
    assert.equal(replies[2], 'pong');

    // Owner bypasses cooldown
    await handler.handle(
      makeMessage({
        senderId: '628999999999@s.whatsapp.net',
        senderPhoneNumber: '628999999999',
        text: '!ping',
      }),
    );
    await handler.handle(
      makeMessage({
        senderId: '628999999999@s.whatsapp.net',
        senderPhoneNumber: '628999999999',
        text: '!ping',
      }),
    );
    assert.equal(replies[3], 'pong');
    assert.equal(replies[4], 'pong');
  });

  it('enforces owner, groupOnly, and privateOnly permissions', async () => {
    const replies: string[] = [];
    const registry = new CommandRegistry();
    registry.register(
      {
        name: 'admin',
        description: 'owner only',
        permission: 'owner',
        async execute(ctx) {
          await ctx.reply('admin ok');
        },
      },
      'core',
    );
    registry.register(
      {
        name: 'grp',
        description: 'group only',
        groupOnly: true,
        async execute(ctx) {
          await ctx.reply('group ok');
        },
      },
      'core',
    );
    registry.register(
      {
        name: 'dm',
        description: 'private only',
        privateOnly: true,
        async execute(ctx) {
          await ctx.reply('dm ok');
        },
      },
      'core',
    );

    const handler = new MessageHandler({
      prefix: '!',
      botName: 'NOVA',
      startedAt: new Date(),
      allowSelfMessages: false,
      dedupCacheSize: 50,
      gateway: createMockGateway(replies),
      ownerAuth: new OwnerAuthService({ ownerNumbers: ['628999999999'], ownerLids: [] }),
      registry,
      middlewares: [permissionMiddleware],
      logger: createNoopLogger(),
    });

    await handler.handle(makeMessage({ text: '!admin' }));
    await handler.handle(makeMessage({ text: '!grp', isGroup: false }));
    await handler.handle(makeMessage({ text: '!dm', isGroup: true, chatId: '123@g.us' }));

    assert.match(replies[0] ?? '', /Access denied/);
    assert.match(replies[1] ?? '', /group chats/);
    assert.match(replies[2] ?? '', /private chats/);
  });

  it('isolates errors thrown by command execution', async () => {
    const replies: string[] = [];
    const registry = new CommandRegistry();
    registry.register(
      {
        name: 'boom',
        description: 'throws',
        async execute() {
          throw new Error('unexpected crash');
        },
      },
      'broken-plugin',
    );

    const handler = new MessageHandler({
      prefix: '!',
      botName: 'NOVA',
      startedAt: new Date(),
      allowSelfMessages: false,
      dedupCacheSize: 50,
      gateway: createMockGateway(replies),
      ownerAuth: new OwnerAuthService({ ownerNumbers: [], ownerLids: [] }),
      registry,
      middlewares: [loggingMiddleware, permissionMiddleware],
      logger: createNoopLogger(),
    });

    await assert.doesNotReject(() => handler.handle(makeMessage({ text: '!boom' })));
    assert.match(replies[0] ?? '', /unexpected error/i);
  });
});
