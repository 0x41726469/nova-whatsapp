import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  aggregateBaileysPollVotes,
  normalizeJidSafe,
} from '../src/adapters/whatsapp/baileys-gateway.js';
import { CommandRegistry } from '../src/core/command-registry.js';
import { createInMemoryRepositories } from '../src/core/memory-repositories.js';
import { MessageHandler } from '../src/core/message-handler.js';
import { OwnerAuthService } from '../src/core/owner-auth.js';
import { PluginManager } from '../src/core/plugin-manager.js';
import { StatusMonitorService } from '../src/core/status-monitor.js';
import type {
  CommandHandler,
  CommandLogger,
  GatewayStatus,
  MessageKeyRef,
  MessagingGateway,
  NormalizedMessage,
  PollCreateInput,
  PollSendResult,
  PresenceEntry,
  PresenceState,
} from '../src/core/types.js';
import {
  formatPollResultText,
  interactionPlugin,
  parsePollInput,
} from '../src/plugins/interaction/index.js';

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

function createMockGateway(options: { throwOnPresence?: boolean } = {}): {
  gateway: MessagingGateway;
  sentTexts: Array<{ chatId: string; text: string }>;
  reactions: Array<{ chatId: string; targetKey: MessageKeyRef; emoji: string }>;
  presences: Array<{ chatId: string; state: PresenceState }>;
  pollsSent: Array<{ chatId: string; input: PollCreateInput }>;
  setPresenceCache: (entry: PresenceEntry) => void;
} {
  const sentTexts: Array<{ chatId: string; text: string }> = [];
  const reactions: Array<{ chatId: string; targetKey: MessageKeyRef; emoji: string }> = [];
  const presences: Array<{ chatId: string; state: PresenceState }> = [];
  const pollsSent: Array<{ chatId: string; input: PollCreateInput }> = [];
  const presenceMap = new Map<string, PresenceEntry>();

  const gateway: MessagingGateway = {
    start: async () => {},
    stop: async () => {},
    sendText: async (chatId, text) => {
      sentTexts.push({ chatId, text });
      return `txt-${sentTexts.length}`;
    },
    sendPresence: async (chatId, state) => {
      if (options.throwOnPresence) {
        throw new Error('simulated presence failure');
      }
      presences.push({ chatId, state });
    },
    subscribePresence: async () => {},
    getPresence: (jid) => presenceMap.get(normalizeJidSafe(jid)) ?? null,
    sendReaction: async (chatId, targetKey, emoji) => {
      reactions.push({ chatId, targetKey, emoji });
      return `react-${reactions.length}`;
    },
    sendPoll: async (chatId, input): Promise<PollSendResult> => {
      pollsSent.push({ chatId, input });
      const msgId = `poll-msg-${pollsSent.length}`;
      return {
        messageId: msgId,
        chatId,
        creatorJid: '628000000000@s.whatsapp.net',
        key: { remoteJid: chatId, id: msgId, fromMe: true },
        rawMessageJson: {
          pollCreationMessageV3: {
            name: input.name,
            options: input.values.map((v) => ({ optionName: v })),
            selectableOptionsCount: input.selectableCount,
          },
        },
        pollEncKeyB64: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
      };
    },
    onMessage: () => {},
    getStatus: (): GatewayStatus => ({
      connection: 'open',
      connectedAt: new Date(),
      reconnectAttempts: 0,
      botJid: '628000000000@s.whatsapp.net',
    }),
  };

  return {
    gateway,
    sentTexts,
    reactions,
    presences,
    pollsSent,
    setPresenceCache: (entry) => {
      presenceMap.set(normalizeJidSafe(entry.jid), entry);
    },
  };
}

function makeMessage(overrides: Partial<NormalizedMessage> = {}): NormalizedMessage {
  return {
    id: `msg-${Math.random().toString(36).slice(2, 8)}`,
    chatId: '6281234567890@s.whatsapp.net',
    senderId: '6281234567890@s.whatsapp.net',
    senderPhoneNumber: '6281234567890',
    senderLid: null,
    senderName: 'User',
    text: '',
    isGroup: false,
    isFromMe: false,
    timestamp: Date.now(),
    ...overrides,
  };
}

describe('Phase 10A — Poll Parser, Voting Aggregation, & Ownership', () => {
  it('parses valid !poll inputs, --multi flag, and rejects <2 or >12 options', () => {
    const single = parsePollInput('Makan apa? | Bakso | Mie Ayam | Soto');
    assert.equal(single.question, 'Makan apa?');
    assert.deepEqual(single.options, ['Bakso', 'Mie Ayam', 'Soto']);
    assert.equal(single.selectableCount, 1);
    assert.equal(single.multi, false);

    const multi = parsePollInput('Pilih hari | Senin | Selasa | Rabu --multi');
    assert.equal(multi.multi, true);
    assert.equal(multi.selectableCount, 3);
    assert.deepEqual(multi.options, ['Senin', 'Selasa', 'Rabu']);

    assert.throws(() => parsePollInput('Pertanyaan saja | Satu'));
    const thirteen = ['Q', ...Array.from({ length: 13 }, (_, i) => `Opt ${i + 1}`)].join(' | ');
    assert.throws(() => parsePollInput(thirteen));
    assert.throws(() => parsePollInput('Dup? | Sama | sama'));
  });

  it('normalizes LID :device suffixes and aggregates decrypted poll votes', () => {
    assert.equal(normalizeJidSafe('123456789012345:12@lid'), '123456789012345@lid');
    assert.equal(normalizeJidSafe('6281234567890:5@s.whatsapp.net'), '6281234567890@s.whatsapp.net');

    const opt1Hash = createHash('sha256').update('Bakso').digest();
    const opt2Hash = createHash('sha256').update('Soto').digest();

    const votes = aggregateBaileysPollVotes(
      {
        pollCreationMessageV3: {
          name: 'Makan apa?',
          options: [{ optionName: 'Bakso' }, { optionName: 'Soto' }],
          selectableOptionsCount: 1,
        },
      },
      [
        {
          pollUpdateMessageKey: {
            remoteJid: '120363000111@g.us',
            id: 'upd-1',
            fromMe: false,
            participant: '123456789012345:4@lid',
          },
          vote: {
            selectedOptions: [opt1Hash],
          },
        },
        {
          pollUpdateMessageKey: {
            remoteJid: '120363000111@g.us',
            id: 'upd-2',
            fromMe: false,
            participant: '62899999999:0@s.whatsapp.net',
          },
          vote: {
            selectedOptions: [opt2Hash],
          },
        },
      ],
      '628000000000:1@s.whatsapp.net',
    );

    assert.deepEqual(votes['Bakso'], ['123456789012345@lid']);
    assert.deepEqual(votes['Soto'], ['62899999999@s.whatsapp.net']);
  });

  it('creates polls, shows results, and enforces creator/owner on !pollclose via MessageHandler', async () => {
    const mock = createMockGateway();
    const repos = createInMemoryRepositories();
    const registry = new CommandRegistry();
    for (const cmd of interactionPlugin.commands) {
      registry.register(cmd, interactionPlugin.name);
    }

    const ownerAuth = new OwnerAuthService({
      ownerNumbers: ['6281111111111'],
      ownerLids: [],
    });

    const handler = new MessageHandler({
      prefix: '!',
      botName: 'NOVA',
      startedAt: new Date(),
      allowSelfMessages: false,
      dedupCacheSize: 100,
      gateway: mock.gateway,
      ownerAuth,
      registry,
      userRepository: repos.users,
      pollRepository: repos.polls,
      logger: createSilentLogger(),
    });

    // User A creates a poll in group
    await handler.handle(
      makeMessage({
        chatId: '120363000111@g.us',
        senderId: '6282222222222@s.whatsapp.net',
        senderPhoneNumber: '6282222222222',
        isGroup: true,
        text: '!poll Framework? | TS | Go',
      }),
    );

    assert.equal(mock.pollsSent.length, 1);
    const createdPolls = await repos.polls.listByChat('120363000111@g.us', 5);
    assert.equal(createdPolls.length, 1);
    const shortId = createdPolls[0]!.shortId;

    // Simulate vote update persisted
    await repos.polls.updateVotes(createdPolls[0]!.messageId, {
      TS: ['6282222222222@s.whatsapp.net'],
      Go: [],
    });

    // User B (non-creator, non-owner) tries to close -> denied
    await handler.handle(
      makeMessage({
        chatId: '120363000111@g.us',
        senderId: '6283333333333@s.whatsapp.net',
        senderPhoneNumber: '6283333333333',
        isGroup: true,
        text: `!pollclose ${shortId}`,
      }),
    );
    assert.match(mock.sentTexts[mock.sentTexts.length - 1]!.text, /Hanya pembuat poll atau owner/);

    // Check !pollresult
    await handler.handle(
      makeMessage({
        chatId: '120363000111@g.us',
        senderId: '6283333333333@s.whatsapp.net',
        senderPhoneNumber: '6283333333333',
        isGroup: true,
        text: `!pollresult ${shortId}`,
      }),
    );
    const resultMsg = mock.sentTexts[mock.sentTexts.length - 1]!.text;
    assert.match(resultMsg, /100% \(1\)/);
    assert.match(resultMsg, /Voters: 1/);

    // Creator closes poll -> allowed
    await handler.handle(
      makeMessage({
        chatId: '120363000111@g.us',
        senderId: '6282222222222@s.whatsapp.net',
        senderPhoneNumber: '6282222222222',
        isGroup: true,
        text: `!pollclose ${shortId}`,
      }),
    );
    const closed = await repos.polls.findByShortId(shortId);
    assert.equal(closed?.isClosed, true);
    assert.match(formatPollResultText(closed!), /Status: Closed/);
  });
});

describe('Phase 10A — StatusMonitorService & Privacy', () => {
  it('enforces FIFO buffer limit of 50, defaults autoRead=false, and masks PII in DM only', async () => {
    const monitor = new StatusMonitorService();
    assert.equal(monitor.isEnabled(), true);
    assert.equal(monitor.isAutoReadEnabled(), false);
    assert.equal(monitor.getBufferSize(), 50);

    for (let i = 1; i <= 55; i++) {
      monitor.recordStatus({
        id: `st-${i}`,
        senderJid: `6281234567${String(i).padStart(2, '0')}@s.whatsapp.net`,
        chatId: 'status@broadcast',
        kind: i % 3 === 0 ? 'group' : 'personal',
        contentType: 'text',
        snippet: `Status #${i}`,
        timestampMs: 1_700_000_000_000 + i * 1000,
      });
    }

    assert.equal(monitor.count(), 50);
    const listed = monitor.list(5);
    assert.equal(listed[0]!.id, 'st-55');
    assert.equal(listed[0]!.senderDisplay.includes('***'), true);

    const mock = createMockGateway();
    const registry = new CommandRegistry();
    for (const cmd of interactionPlugin.commands) {
      registry.register(cmd, interactionPlugin.name);
    }
    const ownerAuth = new OwnerAuthService({ ownerNumbers: ['6281111111111'], ownerLids: [] });
    const handler = new MessageHandler({
      prefix: '!',
      botName: 'NOVA',
      startedAt: new Date(),
      allowSelfMessages: false,
      dedupCacheSize: 50,
      gateway: mock.gateway,
      ownerAuth,
      registry,
      statusMonitor: monitor,
      logger: createSilentLogger(),
    });

    // !statusmon list in group is blocked for privacy
    await handler.handle(
      makeMessage({
        chatId: '120363000111@g.us',
        senderId: '6281111111111@s.whatsapp.net',
        senderPhoneNumber: '6281111111111',
        isGroup: true,
        text: '!statusmon list',
      }),
    );
    assert.match(mock.sentTexts[mock.sentTexts.length - 1]!.text, /hanya dapat dilihat melalui chat pribadi/);

    // !statusmon list in DM shows masked entries
    await handler.handle(
      makeMessage({
        chatId: '6281111111111@s.whatsapp.net',
        senderId: '6281111111111@s.whatsapp.net',
        senderPhoneNumber: '6281111111111',
        isGroup: false,
        text: '!statusmon list',
      }),
    );
    const dmReply = mock.sentTexts[mock.sentTexts.length - 1]!.text;
    assert.match(dmReply, /Status Monitor/);
    assert.equal(dmReply.includes('628123456755'), false);
  });
});

describe('Phase 10A — Presence, Auto-Typing, !react, & MessageHandler Wiring', () => {
  it('wires react, sendPresence, slow auto-typing, and never fails commands if presence throws', async () => {
    const mock = createMockGateway({ throwOnPresence: true });
    const repos = createInMemoryRepositories();
    const monitor = new StatusMonitorService();
    const registry = new CommandRegistry();

    for (const cmd of interactionPlugin.commands) {
      registry.register(cmd, interactionPlugin.name);
    }

    let sawReact = false;
    let sawSendPresence = false;
    let sawPollRepo = false;
    let sawStatusMonitor = false;

    const slowProbeCmd: CommandHandler = {
      name: 'slowprobe',
      description: 'Test slow command wiring',
      permission: 'public',
      slow: true,
      async execute(ctx) {
        sawReact = typeof ctx.react === 'function';
        sawSendPresence = typeof ctx.sendPresence === 'function';
        sawPollRepo = ctx.pollRepository === repos.polls;
        sawStatusMonitor = ctx.statusMonitor === monitor;
        await ctx.react?.('✅');
        await ctx.sendPresence?.('composing');
        await ctx.reply('probe-ok');
      },
    };
    registry.register(slowProbeCmd, 'test');

    const ownerAuth = new OwnerAuthService({ ownerNumbers: ['6281111111111'], ownerLids: [] });
    const handler = new MessageHandler({
      prefix: '!',
      botName: 'NOVA',
      startedAt: new Date(),
      allowSelfMessages: false,
      dedupCacheSize: 50,
      gateway: mock.gateway,
      ownerAuth,
      registry,
      pollRepository: repos.polls,
      statusMonitor: monitor,
      autoTypingIndicator: true,
      logger: createSilentLogger(),
    });

    await handler.handle(
      makeMessage({
        id: 'cmd-1',
        chatId: '6281111111111@s.whatsapp.net',
        senderId: '6281111111111@s.whatsapp.net',
        senderPhoneNumber: '6281111111111',
        text: '!slowprobe',
      }),
    );

    assert.equal(sawReact, true);
    assert.equal(sawSendPresence, true);
    assert.equal(sawPollRepo, true);
    assert.equal(sawStatusMonitor, true);
    assert.equal(mock.sentTexts[0]!.text, 'probe-ok');
    assert.equal(mock.reactions[0]!.emoji, '✅');
    assert.equal(mock.reactions[0]!.targetKey.id, 'cmd-1');

    // Test !react on quoted message and !react clear
    await handler.handle(
      makeMessage({
        id: 'cmd-2',
        chatId: '120363000111@g.us',
        senderId: '6282222222222@s.whatsapp.net',
        senderPhoneNumber: '6282222222222',
        isGroup: true,
        quotedMessageId: 'target-quoted-99',
        quotedSenderId: '6283333333333@s.whatsapp.net',
        quotedMessageFromMe: false,
        text: '!react 🔥',
      }),
    );
    assert.equal(mock.reactions[1]!.targetKey.id, 'target-quoted-99');
    assert.equal(mock.reactions[1]!.emoji, '🔥');

    await handler.handle(
      makeMessage({
        id: 'cmd-3',
        chatId: '120363000111@g.us',
        senderId: '6282222222222@s.whatsapp.net',
        senderPhoneNumber: '6282222222222',
        isGroup: true,
        quotedMessageId: 'target-quoted-99',
        quotedSenderId: '6283333333333@s.whatsapp.net',
        quotedMessageFromMe: false,
        text: '!react clear',
      }),
    );
    assert.equal(mock.reactions[2]!.targetKey.id, 'target-quoted-99');
    assert.equal(mock.reactions[2]!.emoji, '');
  });

  it('records composing and paused when sendPresence succeeds on slow commands', async () => {
    const mock = createMockGateway({ throwOnPresence: false });
    const registry = new CommandRegistry();
    registry.register(
      {
        name: 'slowok',
        description: 'Slow ok',
        slow: true,
        async execute(ctx) {
          await ctx.reply('done');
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
      ownerAuth: new OwnerAuthService({ ownerNumbers: [], ownerLids: [] }),
      registry,
      autoTypingIndicator: true,
      logger: createSilentLogger(),
    });

    await handler.handle(makeMessage({ text: '!slowok' }));
    assert.equal(mock.presences.some((p) => p.state === 'composing'), true);
    assert.equal(mock.presences.some((p) => p.state === 'paused'), true);
  });

  it('loads interaction plugin via PluginManager.loadFromDirectory (verifying default export)', async () => {
    const registry = new CommandRegistry();
    const pluginManager = new PluginManager({
      registry,
      logger: createSilentLogger(),
    });

    const loadedCount = await pluginManager.loadFromDirectory(resolve('src/plugins'));
    assert.ok(loadedCount >= 1);
    await pluginManager.initializeAll();

    const interactionInfo = pluginManager.listPlugins().find((p) => p.name === 'interaction');
    assert.ok(interactionInfo, 'interaction plugin must be discovered by PluginManager');
    assert.equal(interactionInfo.state, 'enabled');
    assert.ok(registry.resolve('react'));
    assert.ok(registry.resolve('poll'));
    assert.ok(registry.resolve('pollresult'));
    assert.ok(registry.resolve('pollclose'));
    assert.ok(registry.resolve('presence'));
    assert.ok(registry.resolve('statusmon'));

    await pluginManager.shutdownAll();
  });
});
