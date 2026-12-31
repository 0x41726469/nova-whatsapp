import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { CommandRegistry } from '../src/core/command-registry.js';
import { MessageHandler } from '../src/core/message-handler.js';
import { OwnerAuthService } from '../src/core/owner-auth.js';
import { PluginManager } from '../src/core/plugin-manager.js';
import type { MessagingGateway, NormalizedMessage } from '../src/core/types.js';
import helpPlugin from '../src/plugins/help/index.js';
import { createLogger } from '../src/utils/logger.js';

function makeMsg(text: string, overrides: Partial<NormalizedMessage> = {}): NormalizedMessage {
  return {
    id: `m-${Math.random().toString(36).slice(2, 10)}`,
    chatId: '628111111111@s.whatsapp.net',
    senderId: '628111111111@s.whatsapp.net',
    senderPhoneNumber: '628111111111',
    senderLid: null,
    senderName: 'Tester',
    text,
    isGroup: false,
    isFromMe: false,
    timestamp: Date.now(),
    ...overrides,
  };
}

describe('Menu & Help Redesign (!menu / !help)', () => {
  it('ships original assets/menu.png banner file', () => {
    assert.equal(existsSync(resolve('assets/menu.png')), true);
  });

  it('sends banner image with short category caption, supports !menu <kategori> & !help <cmd>, and hides owner/disabled plugins', async () => {
    const logger = createLogger('silent', false);
    const registry = new CommandRegistry();
    const manager = new PluginManager({ registry, logger });

    registry.register(
      { name: 'ping', description: 'Check bot', permission: 'public', execute: async () => {} },
      'core',
    );
    registry.register(
      { name: 'status', description: 'Owner status', permission: 'owner', execute: async () => {} },
      'core',
    );

    manager.register(helpPlugin);
    manager.register({
      name: 'utility',
      version: '1.0.0',
      description: 'Utility',
      defaultEnabled: true,
      defaultConfig: {},
      commands: [
        {
          name: 'weather',
          aliases: ['cuaca'],
          description: 'Weather lookup',
          permission: 'public',
          execute: async () => {},
        },
      ],
    });
    manager.register({
      name: 'disabled-mod',
      version: '1.0.0',
      description: 'Disabled',
      defaultEnabled: false,
      defaultConfig: {},
      commands: [
        { name: 'secretmod', description: 'Hidden', permission: 'public', execute: async () => {} },
      ],
    });
    await manager.initializeAll();

    const textReplies: string[] = [];
    const imagesSent: Array<{ caption?: string; bytes: number }> = [];
    const gateway: MessagingGateway = {
      start: async () => {},
      stop: async () => {},
      sendText: async (_chatId, text) => {
        textReplies.push(text);
        return 't1';
      },
      sendImage: async (_chatId, buf, opts) => {
        imagesSent.push({
          ...(opts?.caption !== undefined ? { caption: opts.caption } : {}),
          bytes: buf.byteLength,
        });
        return 'i1';
      },
      getStatus: () => ({
        connection: 'open',
        connectedAt: new Date(),
        reconnectAttempts: 0,
        botJid: '628000000000@s.whatsapp.net',
      }),
    };

    const handler = new MessageHandler({
      prefix: '!',
      botName: 'NOVA',
      startedAt: new Date(),
      allowSelfMessages: false,
      dedupCacheSize: 50,
      gateway,
      ownerAuth: new OwnerAuthService({ ownerNumbers: ['628999999999'], ownerLids: [] }),
      registry,
      pluginController: manager,
      logger,
    });

    // Non-owner !menu sends image + caption, hides !status & !secretmod
    await handler.handle(makeMsg('!menu'));
    assert.equal(imagesSent.length, 1);
    assert.ok(imagesSent[0]!.bytes > 1000);
    assert.match(imagesSent[0]!.caption ?? '', /Dasar/);
    assert.doesNotMatch(imagesSent[0]!.caption ?? '', /!status/);
    assert.doesNotMatch(imagesSent[0]!.caption ?? '', /!secretmod/);

    // !menu dasar lists commands with short Indonesian explanation + example
    await handler.handle(makeMsg('!menu dasar'));
    assert.match(textReplies.at(-1) ?? '', /Menu Dasar/);
    assert.match(textReplies.at(-1) ?? '', /!weather/);
    assert.match(textReplies.at(-1) ?? '', /Contoh:/);
    assert.doesNotMatch(textReplies.at(-1) ?? '', /!status/);

    // !help weather shows Indonesian detail + example
    await handler.handle(makeMsg('!help weather'));
    assert.match(textReplies.at(-1) ?? '', /Penjelasan:/);
    assert.match(textReplies.at(-1) ?? '', /Contoh: `!weather Jakarta`/);

    // Owner sees !status in !menu dasar
    await handler.handle(
      makeMsg('!menu dasar', {
        senderId: '628999999999@s.whatsapp.net',
        senderPhoneNumber: '628999999999',
      }),
    );
    assert.match(textReplies.at(-1) ?? '', /!status/);
  });

  it('falls back to text menu when sendImage throws', async () => {
    const logger = createLogger('silent', false);
    const registry = new CommandRegistry();
    const manager = new PluginManager({ registry, logger });
    registry.register(
      { name: 'ping', description: 'Check bot', permission: 'public', execute: async () => {} },
      'core',
    );
    manager.register(helpPlugin);
    await manager.initializeAll();

    const textReplies: string[] = [];
    const gateway: MessagingGateway = {
      start: async () => {},
      stop: async () => {},
      sendText: async (_chatId, text) => {
        textReplies.push(text);
        return 't1';
      },
      sendImage: async () => {
        throw new Error('image upload failed');
      },
      getStatus: () => ({
        connection: 'open',
        connectedAt: new Date(),
        reconnectAttempts: 0,
        botJid: '628000000000@s.whatsapp.net',
      }),
    };

    const handler = new MessageHandler({
      prefix: '!',
      botName: 'NOVA',
      startedAt: new Date(),
      allowSelfMessages: false,
      dedupCacheSize: 50,
      gateway,
      ownerAuth: new OwnerAuthService({ ownerNumbers: [], ownerLids: [] }),
      registry,
      pluginController: manager,
      logger,
    });

    await handler.handle(makeMsg('!menu'));
    assert.equal(textReplies.length, 1);
    assert.match(textReplies[0] ?? '', /Dasar/);
    assert.match(textReplies[0] ?? '', /!ping/);
  });

  it('sends interactive category list on !menu and quick-reply buttons on !menu <kategori> (fail-soft)', async () => {
    const logger = createLogger('silent', false);
    const registry = new CommandRegistry();
    const manager = new PluginManager({ registry, logger });
    registry.register(
      { name: 'ping', description: 'Check bot', permission: 'public', execute: async () => {} },
      'core',
    );
    registry.register(
      { name: 'status', description: 'Owner status', permission: 'owner', execute: async () => {} },
      'core',
    );
    manager.register(helpPlugin);
    await manager.initializeAll();

    const textReplies: string[] = [];
    const listCalls: Array<{ rowIds: string[] }> = [];
    const buttonCalls: Array<{ buttonIds: string[] }> = [];

    const gateway: MessagingGateway = {
      start: async () => {},
      stop: async () => {},
      sendText: async (_chatId, text) => {
        textReplies.push(text);
        return 't1';
      },
      sendListMessage: async (_chatId, input) => {
        listCalls.push({
          rowIds: input.sections.flatMap((s) => s.rows.map((r) => r.id)),
        });
        return 'l1';
      },
      sendQuickReplies: async (_chatId, input) => {
        buttonCalls.push({
          buttonIds: input.buttons.map((b) => b.id),
        });
        return 'b1';
      },
      getStatus: () => ({
        connection: 'open',
        connectedAt: new Date(),
        reconnectAttempts: 0,
        botJid: '628000000000@s.whatsapp.net',
      }),
    };

    const handler = new MessageHandler({
      prefix: '!',
      botName: 'NOVA',
      startedAt: new Date(),
      allowSelfMessages: false,
      dedupCacheSize: 50,
      interactiveMessagesEnabled: true,
      gateway,
      ownerAuth: new OwnerAuthService({ ownerNumbers: ['628999999999'], ownerLids: [] }),
      registry,
      pluginController: manager,
      logger,
    });

    // Non-owner !menu -> sends interactive list with '!menu dasar'
    await handler.handle(makeMsg('!menu'));
    assert.equal(listCalls.length, 1);
    assert.ok(listCalls[0]!.rowIds.includes('!menu dasar'));
    assert.ok(!listCalls[0]!.rowIds.includes('!menu sistem'));

    // Non-owner !menu dasar -> sends quick reply buttons without '!help status'
    await handler.handle(makeMsg('!menu dasar'));
    assert.equal(buttonCalls.length, 1);
    assert.ok(buttonCalls[0]!.buttonIds.includes('!menu'));
    assert.ok(buttonCalls[0]!.buttonIds.includes('!help ping'));
    assert.ok(!buttonCalls[0]!.buttonIds.includes('!help status'));
  });
});
