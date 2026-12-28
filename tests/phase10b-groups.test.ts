import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  extractInteractiveCommandText,
  formatListFallbackText,
  formatQuickRepliesFallbackText,
  restorePollMessageFromRecord,
  sanitizeInteractiveCommandId,
} from '../src/adapters/whatsapp/baileys-gateway.js';
import { CommandRegistry } from '../src/core/command-registry.js';
import { GroupEventHandler, renderWelcomeTemplate } from '../src/core/group-events.js';
import { createInMemoryRepositories } from '../src/core/memory-repositories.js';
import { MessageHandler } from '../src/core/message-handler.js';
import { OwnerAuthService } from '../src/core/owner-auth.js';
import { PluginManager } from '../src/core/plugin-manager.js';
import type {
  CommandLogger,
  GatewayStatus,
  GroupEventInput,
  GroupInfo,
  ListMessageInput,
  MessagingGateway,
  NormalizedMessage,
  QuickReplyInput,
} from '../src/core/types.js';
import { permissionMiddleware } from '../src/middleware/builtin.js';
import {
  groupInteractionPlugin,
  parseGroupEventInput,
} from '../src/plugins/group-interaction/index.js';

function createSilentLogger(): CommandLogger {
  const logger: CommandLogger = {
    info: () => {},
    warn: () => {},
    error: () => {},
    debug: () => {},
    child: () => logger,
  };
  return logger;
}

function createMockGateway(options: {
  groupInfo?: GroupInfo;
  throwOnEvent?: boolean;
} = {}): {
  gateway: MessagingGateway;
  sentTexts: Array<{ chatId: string; text: string; mentions?: string[] }>;
  eventsSent: Array<{ chatId: string; input: GroupEventInput }>;
  quickRepliesSent: Array<{ chatId: string; input: QuickReplyInput }>;
  listsSent: Array<{ chatId: string; input: ListMessageInput }>;
} {
  const sentTexts: Array<{ chatId: string; text: string; mentions?: string[] }> = [];
  const eventsSent: Array<{ chatId: string; input: GroupEventInput }> = [];
  const quickRepliesSent: Array<{ chatId: string; input: QuickReplyInput }> = [];
  const listsSent: Array<{ chatId: string; input: ListMessageInput }> = [];

  const defaultGroup: GroupInfo = options.groupInfo ?? {
    id: '120363000111@g.us',
    subject: 'NOVA Dev Group',
    description: 'Testing group description',
    ownerJid: '6281111111111@s.whatsapp.net',
    creationSec: 1_700_000_000,
    size: 3,
    announce: false,
    restrict: true,
    participants: [
      { id: '6281111111111@s.whatsapp.net', admin: 'superadmin' },
      { id: '6282222222222@s.whatsapp.net', admin: 'admin' },
      { id: '6283333333333@s.whatsapp.net', admin: null },
    ],
  };

  const gateway: MessagingGateway = {
    start: async () => {},
    stop: async () => {},
    sendText: async (chatId, text, _replyTo, mentions) => {
      sentTexts.push({ chatId, text, ...(mentions ? { mentions } : {}) });
      return `txt-${sentTexts.length}`;
    },
    getGroupInfo: async (chatId) => (chatId.endsWith('@g.us') ? defaultGroup : null),
    getGroupInviteCode: async () => 'AbCdEf123456',
    sendGroupEvent: async (chatId, input) => {
      if (options.throwOnEvent) {
        throw new Error('simulated native event unsupported');
      }
      eventsSent.push({ chatId, input });
      return `evt-${eventsSent.length}`;
    },
    sendQuickReplies: async (chatId, input) => {
      quickRepliesSent.push({ chatId, input });
      return `qr-${quickRepliesSent.length}`;
    },
    sendListMessage: async (chatId, input) => {
      listsSent.push({ chatId, input });
      return `lst-${listsSent.length}`;
    },
    onMessage: () => {},
    getStatus: (): GatewayStatus => ({
      connection: 'open',
      connectedAt: new Date(),
      reconnectAttempts: 0,
      botJid: '628000000000@s.whatsapp.net',
    }),
  };

  return { gateway, sentTexts, eventsSent, quickRepliesSent, listsSent };
}

function makeGroupMsg(overrides: Partial<NormalizedMessage> = {}): NormalizedMessage {
  return {
    id: `msg-${Math.random().toString(36).slice(2, 8)}`,
    chatId: '120363000111@g.us',
    senderId: '6283333333333@s.whatsapp.net',
    senderPhoneNumber: '6283333333333',
    senderLid: null,
    senderName: 'Member',
    text: '',
    isGroup: true,
    isFromMe: false,
    timestamp: Date.now(),
    ...overrides,
  };
}

describe('Phase 10B — Poll Secret Restore & GroupEventHandler', () => {
  it('restores poll_enc_key_b64 onto messageContextInfo.messageSecret', () => {
    const keyB64 = Buffer.from('0123456789abcdef0123456789abcdef').toString('base64');
    const restored = restorePollMessageFromRecord(
      {
        pollCreationMessageV3: {
          name: 'Test Poll',
          options: [{ optionName: 'A' }, { optionName: 'B' }],
          selectableOptionsCount: 1,
        },
      },
      keyB64,
    );

    assert.ok(restored.messageContextInfo?.messageSecret);
    assert.equal(
      Buffer.from(restored.messageContextInfo.messageSecret).toString('base64'),
      keyB64,
    );
  });

  it('keeps group welcome/leave/events OFF by default and renders template when enabled', async () => {
    const mock = createMockGateway();
    const repos = createInMemoryRepositories();
    const handler = new GroupEventHandler({
      gateway: mock.gateway,
      groupSettingsRepository: repos.groupSettings,
      logger: createSilentLogger(),
    });

    // Default OFF -> no message sent
    await handler.handleParticipantsUpdate({
      chatId: '120363000111@g.us',
      actorJid: '6281111111111@s.whatsapp.net',
      participants: ['6284444444444@s.whatsapp.net'],
      action: 'add',
    });
    assert.equal(mock.sentTexts.length, 0);

    // Enable welcome + custom template + events
    await repos.groupSettings.upsertSettings('120363000111@g.us', {
      welcomeEnabled: true,
      welcomeMessage: 'Halo {user}, selamat bergabung di {group}!',
      eventsEnabled: true,
    });

    await handler.handleParticipantsUpdate({
      chatId: '120363000111@g.us',
      actorJid: '6281111111111@s.whatsapp.net',
      participants: ['6284444444444@s.whatsapp.net'],
      action: 'add',
    });
    assert.equal(mock.sentTexts.length, 1);
    assert.equal(
      mock.sentTexts[0]!.text,
      'Halo @6284444444444, selamat bergabung di NOVA Dev Group!',
    );
    assert.deepEqual(mock.sentTexts[0]!.mentions, ['6284444444444@s.whatsapp.net']);

    await handler.handleGroupUpdate({
      chatId: '120363000111@g.us',
      subject: 'NOVA Renamed',
    });
    assert.equal(mock.sentTexts.length, 2);
    assert.match(mock.sentTexts[1]!.text, /NOVA Renamed/);

    assert.equal(
      renderWelcomeTemplate(null, { userMentions: '@a', groupSubject: 'G' }),
      'Selamat datang @a di *G*!',
    );
  });
});

describe('Phase 10B — Group Commands, Admin Auth, & !event', () => {
  it('enforces group admin/owner on !groupinvite and !groupevents, and formats !groupinfo/!groupadmins', async () => {
    const mock = createMockGateway();
    const repos = createInMemoryRepositories();
    const registry = new CommandRegistry();
    for (const cmd of groupInteractionPlugin.commands) {
      registry.register(cmd, groupInteractionPlugin.name);
    }

    const ownerAuth = new OwnerAuthService({ ownerNumbers: ['6289999999999'], ownerLids: [] });
    const handler = new MessageHandler({
      prefix: '!',
      botName: 'NOVA',
      startedAt: new Date(),
      allowSelfMessages: false,
      dedupCacheSize: 50,
      gateway: mock.gateway,
      ownerAuth,
      registry,
      middlewares: [permissionMiddleware],
      groupSettingsRepository: repos.groupSettings,
      interactiveMessagesEnabled: true,
      logger: createSilentLogger(),
    });

    // Regular member blocked on !groupinvite & !groupevents
    await handler.handle(makeGroupMsg({ text: '!groupinvite' }));
    assert.match(mock.sentTexts[0]!.text, /Admin grup atau Owner/);

    await handler.handle(makeGroupMsg({ text: '!groupevents welcome on' }));
    assert.match(mock.sentTexts[1]!.text, /Admin grup atau Owner/);

    // Group admin allowed on !groupinvite & !groupevents
    await handler.handle(
      makeGroupMsg({
        senderId: '6282222222222@s.whatsapp.net',
        senderPhoneNumber: '6282222222222',
        text: '!groupinvite',
      }),
    );
    assert.match(mock.sentTexts[2]!.text, /https:\/\/chat\.whatsapp\.com\/AbCdEf123456/);

    await handler.handle(
      makeGroupMsg({
        senderId: '6282222222222@s.whatsapp.net',
        senderPhoneNumber: '6282222222222',
        text: '!groupevents welcome on',
      }),
    );
    assert.match(mock.sentTexts[3]!.text, /welcome.*ON/);

    await handler.handle(makeGroupMsg({ text: '!groupinfo' }));
    assert.match(mock.sentTexts[4]!.text, /NOVA Dev Group/);
    assert.match(mock.sentTexts[4]!.text, /Welcome: ON/);

    await handler.handle(makeGroupMsg({ text: '!groupadmins' }));
    assert.match(mock.sentTexts[5]!.text, /@6281111111111/);
    assert.match(mock.sentTexts[5]!.text, /@6282222222222/);
  });

  it('parses !event WIB timestamps and falls back to text card if native event fails', async () => {
    const parsed = parseGroupEventInput('2026-12-31 19:30 | Rapat Akhir Tahun | Bahas roadmap | Zoom');
    assert.equal(parsed.name, 'Rapat Akhir Tahun');
    assert.equal(parsed.description, 'Bahas roadmap');
    assert.equal(parsed.locationName, 'Zoom');
    assert.equal(parsed.startDate.toISOString(), '2026-12-31T12:30:00.000Z');

    assert.throws(() => parseGroupEventInput('invalid-date | Rapat'));

    const mock = createMockGateway({ throwOnEvent: true });
    const registry = new CommandRegistry();
    for (const cmd of groupInteractionPlugin.commands) {
      registry.register(cmd, groupInteractionPlugin.name);
    }

    const handler = new MessageHandler({
      prefix: '!',
      botName: 'NOVA',
      startedAt: new Date(),
      allowSelfMessages: false,
      dedupCacheSize: 50,
      gateway: mock.gateway,
      ownerAuth: new OwnerAuthService({ ownerNumbers: [], ownerLids: [] }),
      registry,
      logger: createSilentLogger(),
    });

    await handler.handle(
      makeGroupMsg({ text: '!event 2026-12-31 19:30 | Rapat Akhir Tahun | Bahas roadmap' }),
    );
    assert.equal(mock.sentTexts.length, 1);
    assert.match(mock.sentTexts[0]!.text, /\*Event: Rapat Akhir Tahun\*/);
  });
});

describe('Phase 10B — Interactive Messages, Fallbacks, & Plugin Discovery', () => {
  it('formats numbered text fallbacks and sanitizes interactive button/list responses', async () => {
    const qrFallback = formatQuickRepliesFallbackText({
      text: 'Menu',
      footer: 'Footer',
      buttons: [
        { id: '!help', title: 'Help' },
        { id: '!ping', title: 'Ping' },
      ],
    });
    assert.match(qrFallback, /1\. Help -> `!help`/);

    const listFallback = formatListFallbackText({
      title: 'Title',
      text: 'Pick',
      buttonText: 'Open',
      sections: [{ title: 'Sec', rows: [{ id: '!bal', title: 'Saldo', description: 'Cek' }] }],
    });
    assert.match(listFallback, /1\. Saldo — Cek \(`!bal`\)/);

    assert.equal(sanitizeInteractiveCommandId('!help', '!'), '!help');
    assert.equal(sanitizeInteractiveCommandId('!runtime', '!'), '!runtime');
    assert.equal(sanitizeInteractiveCommandId('!bad\n!ping', '!'), null);
    assert.equal(sanitizeInteractiveCommandId('no-prefix', '!'), null);
    assert.equal(sanitizeInteractiveCommandId('! help', '!'), null);

    const extracted = extractInteractiveCommandText(
      {
        key: { id: 'i1', remoteJid: '6281@s.whatsapp.net', fromMe: false },
        message: {
          templateButtonReplyMessage: {
            selectedId: '!ping',
            selectedDisplayText: 'Ping',
          },
        },
      },
      '!',
    );
    assert.equal(extracted, '!ping');

    // Verify interactive button routing goes through real MessageHandler permissions
    const mock = createMockGateway();
    const registry = new CommandRegistry();
    registry.register(
      {
        name: 'secret',
        description: 'Owner secret',
        permission: 'owner',
        ownerOnly: true,
        async execute(ctx) {
          await ctx.reply('top-secret');
        },
      },
      'test',
    );

    const handler = new MessageHandler({
      prefix: '!',
      botName: 'NOVA',
      startedAt: new Date(),
      allowSelfMessages: false,
      dedupCacheSize: 50,
      gateway: mock.gateway,
      ownerAuth: new OwnerAuthService({ ownerNumbers: ['6289999999999'], ownerLids: [] }),
      registry,
      middlewares: [permissionMiddleware],
      logger: createSilentLogger(),
    });

    await handler.handle(
      makeGroupMsg({
        senderId: '6283333333333@s.whatsapp.net',
        senderPhoneNumber: '6283333333333',
        text: '!secret',
      }),
    );
    assert.match(mock.sentTexts[0]!.text, /owner/i);
  });

  it('discovers group-interaction plugin via PluginManager.loadFromDirectory', async () => {
    const registry = new CommandRegistry();
    const pluginManager = new PluginManager({
      registry,
      logger: createSilentLogger(),
    });

    await pluginManager.loadFromDirectory(resolve('src/plugins'));
    await pluginManager.initializeAll();

    const info = pluginManager.listPlugins().find((p) => p.name === 'group-interaction');
    assert.ok(info, 'group-interaction plugin must be discovered');
    assert.equal(info.state, 'enabled');
    assert.ok(registry.resolve('groupinfo'));
    assert.ok(registry.resolve('groupadmins'));
    assert.ok(registry.resolve('groupinvite'));
    assert.ok(registry.resolve('groupevents'));
    assert.ok(registry.resolve('event'));
    assert.ok(registry.resolve('quick'));

    await pluginManager.shutdownAll();
  });
});
