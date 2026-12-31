import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { AIRequest, AIResponse, AIRouter } from '../src/core/ai.js';
import { AIQuotaTracker, NOVA_BASE_PERSONA_PROMPT } from '../src/core/ai-session.js';
import type { AutomationEngine } from '../src/core/automation-engine.js';
import { CommandRegistry } from '../src/core/command-registry.js';
import { buildFeatureCatalogPrompt } from '../src/core/feature-catalog.js';
import { GroupEventHandler } from '../src/core/group-events.js';
import { createInMemoryRepositories } from '../src/core/memory-repositories.js';
import { MessageHandler } from '../src/core/message-handler.js';
import {
  buildSafeCommandFromIntent,
  ChatAccessControl,
  classifyChatIntent,
  isBotTargetedInGroup,
  MAX_CHAT_REPLY_CHARS,
} from '../src/core/natural-chat.js';
import { OwnerAuthService } from '../src/core/owner-auth.js';
import type { MessagingGateway, NormalizedMessage } from '../src/core/types.js';
import { createCooldownMiddleware, permissionMiddleware } from '../src/middleware/builtin.js';
import { getWibDateParts, makeWibDate } from '../src/core/wib-time.js';
import { parseSmartReminderInput } from '../src/plugins/smart-productivity/helpers.js';
import { createLogger } from '../src/utils/logger.js';

function makeMockGateway(sent: Array<{ chatId: string; text: string }>): MessagingGateway {
  return {
    start: async () => {},
    stop: async () => {},
    sendText: async (chatId, text) => {
      sent.push({ chatId, text });
      return `out-${sent.length}`;
    },
    getStatus: () => ({
      connection: 'open',
      connectedAt: new Date(),
      reconnectAttempts: 0,
      botJid: '628000000001:12@s.whatsapp.net',
      botLid: '999888777666:4@lid',
    }),
  };
}

function makeMockAiRouter(
  handler: (req: AIRequest) => Promise<AIResponse>,
  enabled = true,
): AIRouter {
  return {
    isEnabled: () => enabled,
    listConfiguredProviders: () => (enabled ? ['groq'] : []),
    getDefaultTarget: () => ({ provider: 'groq', model: 'mock-model' }),
    resolveTarget: (spec?: string) => ({ provider: 'groq', model: spec || 'mock-model' }),
    listModels: async () => [],
    generate: handler,
  };
}

function makeMsg(overrides: Partial<NormalizedMessage> = {}): NormalizedMessage {
  return {
    id: `m-${Math.random().toString(36).slice(2, 10)}`,
    chatId: '628111111111@s.whatsapp.net',
    senderId: '628111111111@s.whatsapp.net',
    senderPhoneNumber: '628111111111',
    senderLid: null,
    senderName: 'User',
    text: 'halo',
    isGroup: false,
    isFromMe: false,
    timestamp: Date.now(),
    ...overrides,
  };
}

describe('Natural Chat Mode — Access Control & Targeting (PN + @lid)', () => {
  it('enforces fail-closed group allowlist and DM allowlist', () => {
    const empty = new ChatAccessControl({ allowedGroupIds: [], allowedDmNumbers: [] });
    assert.equal(empty.isGroupAllowed('120363012345678901@g.us'), false);
    assert.equal(empty.isDmChatAllowed(makeMsg(), false), false);
    assert.equal(empty.isDmChatAllowed(makeMsg(), true), true);

    const configured = new ChatAccessControl({
      allowedGroupIds: ['120363012345678901@g.us'],
      allowedDmNumbers: ['628222222222', '555444333222@lid'],
    });
    assert.equal(configured.isGroupAllowed('120363012345678901@g.us'), true);
    assert.equal(configured.isGroupAllowed('120363999999999999@g.us'), false);

    assert.equal(
      configured.isDmChatAllowed(
        makeMsg({ senderId: '628222222222@s.whatsapp.net', senderPhoneNumber: '628222222222' }),
        false,
      ),
      true,
    );
    assert.equal(
      configured.isDmChatAllowed(
        makeMsg({ senderId: '555444333222@lid', senderPhoneNumber: null, senderLid: '555444333222@lid' }),
        false,
      ),
      true,
    );
    assert.equal(
      configured.isDmChatAllowed(
        makeMsg({ senderId: '628333333333@s.whatsapp.net', senderPhoneNumber: '628333333333' }),
        false,
      ),
      false,
    );
  });

  it('detects group bot targeting via reply, isBotMentioned, PN mention, and @lid mention', () => {
    const status = { botJid: '628000000001:5@s.whatsapp.net', botLid: '999888777666:1@lid' };

    assert.equal(isBotTargetedInGroup({ quotedMessageFromMe: true }, status), true);
    assert.equal(isBotTargetedInGroup({ isBotMentioned: true }, status), true);
    assert.equal(
      isBotTargetedInGroup({ mentionedSenderIds: ['628000000001@s.whatsapp.net'] }, status),
      true,
    );
    assert.equal(
      isBotTargetedInGroup({ mentionedSenderIds: ['999888777666@lid'] }, status),
      true,
    );
    assert.equal(
      isBotTargetedInGroup({ mentionedSenderIds: ['628999999999@s.whatsapp.net'] }, status),
      false,
    );
  });

  it('maps only allowed intents and rejects note in groups', () => {
    assert.deepEqual(
      buildSafeCommandFromIntent({ intent: 'weather', city: 'Bandung' }, '!', true),
      { commandText: '!weather Bandung', featureLabel: 'cuaca' },
    );
    assert.deepEqual(
      buildSafeCommandFromIntent({ intent: 'reminder', duration: '15m', text: 'minum air' }, '!', false),
      { commandText: '!sremind 15 menit lagi minum air', featureLabel: 'pengingat' },
    );
    assert.deepEqual(
      buildSafeCommandFromIntent({ intent: 'reminder', when: 'besok jam 9 pagi', text: 'beli beras' }, '!', false),
      { commandText: '!sremind besok jam 9 pagi beli beras', featureLabel: 'pengingat' },
    );
    assert.deepEqual(
      buildSafeCommandFromIntent({ intent: 'reminder', when: 'jam 7 malam', text: 'rapat' }, '!', false),
      { commandText: '!sremind jam 7 malam rapat', featureLabel: 'pengingat' },
    );
    assert.deepEqual(
      buildSafeCommandFromIntent({ intent: 'reminder', when: 'jam 19:30', text: 'meeting' }, '!', false),
      { commandText: '!sremind jam 19:30 meeting', featureLabel: 'pengingat' },
    );
    const ambig7 = buildSafeCommandFromIntent({ intent: 'reminder', when: 'jam 7', text: 'olahraga' }, '!', false);
    assert.ok(ambig7 && 'clarifyText' in ambig7 && /pagi.*malam/i.test(ambig7.clarifyText));
    const ambig9 = buildSafeCommandFromIntent({ intent: 'reminder', when: 'besok jam 9', text: 'cek email' }, '!', false);
    assert.ok(ambig9 && 'clarifyText' in ambig9 && /pagi.*malam/i.test(ambig9.clarifyText));
    assert.deepEqual(
      buildSafeCommandFromIntent({ intent: 'game', game: 'trivia' }, '!', true),
      { commandText: '!trivia start', featureLabel: 'game' },
    );
    assert.deepEqual(
      buildSafeCommandFromIntent({ intent: 'game', game: 'rps', gameMove: 'gunting' }, '!', true),
      { commandText: '!rps gunting', featureLabel: 'game' },
    );
    assert.deepEqual(
      buildSafeCommandFromIntent({ intent: 'game', game: 'rps', gameMove: 'kertas' }, '!', true),
      { commandText: '!rps kertas', featureLabel: 'game' },
    );
    const missingRps = buildSafeCommandFromIntent({ intent: 'game', game: 'rps' }, '!', true);
    assert.ok(missingRps && 'clarifyText' in missingRps && /batu.*gunting.*kertas/i.test(missingRps.clarifyText));
    assert.deepEqual(
      buildSafeCommandFromIntent({ intent: 'sticker' }, '!', true),
      { commandText: '!sticker', featureLabel: 'stiker' },
    );
    const groupNote = buildSafeCommandFromIntent({ intent: 'note', noteAction: 'list' }, '!', true);
    assert.ok(groupNote && 'clarifyText' in groupNote);

    const badDuration = buildSafeCommandFromIntent({ intent: 'reminder', when: '', text: 'tidur' }, '!', false);
    assert.ok(badDuration && 'clarifyText' in badDuration);
  });

  it('accepts chat replies over 1000 chars and truncates cleanly past MAX_CHAT_REPLY_CHARS', async () => {
    let seenMaxTokens: number | undefined;
    const reply1500 = 'halo '.repeat(300).trim(); // ~1499 chars
    const router1500 = makeMockAiRouter(async (req) => {
      seenMaxTokens = req.maxTokens;
      return {
        text: JSON.stringify({ intent: 'chat', reply: reply1500 }),
        provider: 'groq',
        model: 'mock',
        latencyMs: 1,
      };
    });

    const res1500 = await classifyChatIntent({
      aiRouter: router1500,
      userText: 'ceritain panjang',
      isGroup: false,
    });
    assert.equal(res1500.intent, 'chat');
    assert.equal(res1500.reply, reply1500);
    assert.ok((seenMaxTokens ?? 0) >= 1000);

    const reply5000 = 'kata '.repeat(1000).trim(); // ~4999 chars
    const router5000 = makeMockAiRouter(async () => ({
      text: JSON.stringify({ intent: 'chat', reply: reply5000 }),
      provider: 'groq',
      model: 'mock',
      latencyMs: 1,
    }));
    const res5000 = await classifyChatIntent({
      aiRouter: router5000,
      userText: 'super panjang',
      isGroup: false,
    });
    assert.equal(res5000.intent, 'chat');
    assert.ok(res5000.reply && res5000.reply.length <= MAX_CHAT_REPLY_CHARS);
    assert.ok(res5000.reply!.endsWith('...'));
  });
});

describe('Natural Chat Mode — MessageHandler Integration', () => {
  it('blocks disallowed groups for BOTH "!" commands and natural chat', async () => {
    const sent: Array<{ chatId: string; text: string }> = [];
    const registry = new CommandRegistry();
    registry.register(
      {
        name: 'ping',
        description: 'ping',
        permission: 'public',
        execute: async (ctx) => {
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
      allowedGroupIds: ['120363012345678901@g.us'],
      chatModeEnabled: true,
      gateway: makeMockGateway(sent),
      ownerAuth: new OwnerAuthService({ ownerNumbers: ['628111111111'], ownerLids: [] }),
      registry,
      aiRouter: makeMockAiRouter(async () => ({
        text: JSON.stringify({ intent: 'chat', reply: 'yo!' }),
        provider: 'groq',
        model: 'mock',
        latencyMs: 5,
      })),
      logger: createLogger('silent', false),
    });

    // Disallowed group -> ignored for both !ping and @mention chat
    await handler.handle(
      makeMsg({ chatId: '120363999999999999@g.us', isGroup: true, text: '!ping' }),
    );
    await handler.handle(
      makeMsg({
        chatId: '120363999999999999@g.us',
        isGroup: true,
        isBotMentioned: true,
        text: 'halo bot',
      }),
    );
    assert.equal(sent.length, 0);

    // Allowed group -> !ping works, unmentioned chat ignored, @lid mention works
    await handler.handle(
      makeMsg({ chatId: '120363012345678901@g.us', isGroup: true, text: '!ping' }),
    );
    assert.equal(sent.length, 1);
    assert.equal(sent[0]!.text, 'pong');

    await handler.handle(
      makeMsg({
        chatId: '120363012345678901@g.us',
        isGroup: true,
        text: 'ngobrol sama temen',
      }),
    );
    assert.equal(sent.length, 1);

    await handler.handle(
      makeMsg({
        chatId: '120363012345678901@g.us',
        isGroup: true,
        mentionedSenderIds: ['999888777666@lid'],
        text: 'lagi apa nih',
      }),
    );
    assert.equal(sent.length, 2);
    assert.equal(sent[1]!.text, 'yo!');
  });

  it('routes allowed feature through middleware, includes quotedText context, without extra AI rewrite call', async () => {
    const sent: Array<{ chatId: string; text: string }> = [];
    const capturedPrompts: string[] = [];
    const registry = new CommandRegistry();
    registry.register(
      {
        name: 'weather',
        description: 'weather',
        permission: 'public',
        cooldownMs: 1000,
        execute: async (ctx) => {
          await ctx.reply(`*Cuaca ${ctx.command.rawArgs}*\n- Suhu: 29 °C`);
        },
      },
      'utility',
    );

    let callCount = 0;
    const aiRouter = makeMockAiRouter(async (req) => {
      callCount++;
      capturedPrompts.push(req.messages.map((m) => m.content).join('\n'));
      return {
        text: JSON.stringify({ intent: 'weather', city: 'Jakarta' }),
        provider: 'groq',
        model: 'mock',
        latencyMs: 5,
      };
    });

    const handler = new MessageHandler({
      prefix: '!',
      botName: 'NOVA',
      startedAt: new Date(),
      allowSelfMessages: false,
      dedupCacheSize: 50,
      allowedGroupIds: ['120363012345678901@g.us'],
      allowedDmNumbers: ['628222222222'],
      chatModeEnabled: true,
      gateway: makeMockGateway(sent),
      ownerAuth: new OwnerAuthService({ ownerNumbers: ['628111111111'], ownerLids: [] }),
      registry,
      middlewares: [createCooldownMiddleware({ defaultCooldownMs: 1000 }), permissionMiddleware],
      aiRouter,
      aiQuotaTracker: new AIQuotaTracker(10),
      logger: createLogger('silent', false),
    });

    // DM from non-allowed stranger -> ignored
    await handler.handle(
      makeMsg({
        chatId: '628999999999@s.whatsapp.net',
        senderId: '628999999999@s.whatsapp.net',
        senderPhoneNumber: '628999999999',
        text: 'halo',
      }),
    );
    assert.equal(sent.length, 0);

    // Reply in group with quoted context -> triggers weather directly (1 AI call only)
    await handler.handle(
      makeMsg({
        chatId: '120363012345678901@g.us',
        senderId: '628222222222@s.whatsapp.net',
        senderPhoneNumber: '628222222222',
        isGroup: true,
        quotedMessageFromMe: true,
        quotedText: 'Mau jalan ke Jakarta sore ini',
        text: 'cuacanya gimana di situ?',
      }),
    );
    assert.equal(callCount, 1);
    assert.equal(sent.length, 1);
    assert.match(sent[0]!.text, /Cuaca Jakarta/);
    assert.match(capturedPrompts[0]!, /<untrusted_content>/);
    assert.match(capturedPrompts[0]!, /Mau jalan ke Jakarta sore ini/);
  });

  it('notifies briefly when AI fails or quota runs out while keeping "!" working', async () => {
    const sent: Array<{ chatId: string; text: string }> = [];
    const registry = new CommandRegistry();
    registry.register(
      {
        name: 'ping',
        description: 'ping',
        permission: 'public',
        execute: async (ctx) => {
          await ctx.reply('pong');
        },
      },
      'core',
    );

    const quota = new AIQuotaTracker(1);
    const handler = new MessageHandler({
      prefix: '!',
      botName: 'NOVA',
      startedAt: new Date(),
      allowSelfMessages: false,
      dedupCacheSize: 50,
      allowedDmNumbers: ['628222222222'],
      chatModeEnabled: true,
      gateway: makeMockGateway(sent),
      ownerAuth: new OwnerAuthService({ ownerNumbers: ['628111111111'], ownerLids: [] }),
      registry,
      aiRouter: makeMockAiRouter(async () => {
        throw new Error('upstream 503');
      }),
      aiQuotaTracker: quota,
      logger: createLogger('silent', false),
    });

    const dmUser = {
      chatId: '628222222222@s.whatsapp.net',
      senderId: '628222222222@s.whatsapp.net',
      senderPhoneNumber: '628222222222',
    };

    // 1st call fails upstream -> friendly notice
    await handler.handle(makeMsg({ ...dmUser, text: 'halo' }));
    assert.match(sent[0]!.text, /Command `!` tetep jalan/);

    // 2nd call hits quota -> quota notice
    await handler.handle(makeMsg({ ...dmUser, text: 'halo lagi' }));
    assert.match(sent[1]!.text, /Kuota AI/);

    // "!" command still works
    await handler.handle(makeMsg({ ...dmUser, text: '!ping' }));
    assert.equal(sent[2]!.text, 'pong');
  });

  it('isolates captured command output per message when two chats run in parallel', async () => {
    const sent: Array<{ chatId: string; text: string }> = [];
    const registry = new CommandRegistry();

    let releaseChatA!: () => void;
    const chatAGate = new Promise<void>((resolve) => {
      releaseChatA = resolve;
    });
    let chatAStarted!: () => void;
    const chatAStartedPromise = new Promise<void>((resolve) => {
      chatAStarted = resolve;
    });

    registry.register(
      {
        name: 'weather',
        description: 'weather',
        permission: 'public',
        execute: async (ctx) => {
          const city = ctx.command.rawArgs.trim();
          if (city === 'CityA') {
            chatAStarted();
            await chatAGate;
          }
          await ctx.reply(`Cuaca ${city}: 30C`);
        },
      },
      'utility',
    );

    const aiRouter = makeMockAiRouter(async (req) => {
      const content = req.messages.map((m) => m.content).join('\n');
      if (content.includes('Balasan asli fitur:')) {
        if (content.includes('CityA')) {
          return { text: 'CityA cerah 30C (khusus A)', provider: 'groq', model: 'mock', latencyMs: 1 };
        }
        return { text: 'CityB cerah 30C (khusus B)', provider: 'groq', model: 'mock', latencyMs: 1 };
      }
      if (content.includes('cuaca CityA')) {
        return {
          text: JSON.stringify({ intent: 'weather', city: 'CityA' }),
          provider: 'groq',
          model: 'mock',
          latencyMs: 1,
        };
      }
      return {
        text: JSON.stringify({ intent: 'weather', city: 'CityB' }),
        provider: 'groq',
        model: 'mock',
        latencyMs: 1,
      };
    });

    const handler = new MessageHandler({
      prefix: '!',
      botName: 'NOVA',
      startedAt: new Date(),
      allowSelfMessages: false,
      dedupCacheSize: 50,
      allowedGroupIds: ['120363000000000001@g.us', '120363000000000002@g.us'],
      chatModeEnabled: true,
      gateway: makeMockGateway(sent),
      ownerAuth: new OwnerAuthService({ ownerNumbers: ['628111111111'], ownerLids: [] }),
      registry,
      aiRouter,
      logger: createLogger('silent', false),
    });

    const pA = handler.handle(
      makeMsg({
        id: 'par-a',
        chatId: '120363000000000001@g.us',
        senderId: '628111111111@s.whatsapp.net',
        isGroup: true,
        isBotMentioned: true,
        text: 'cuaca CityA',
      }),
    );
    await chatAStartedPromise;

    const pB = handler.handle(
      makeMsg({
        id: 'par-b',
        chatId: '120363000000000002@g.us',
        senderId: '628222222222@s.whatsapp.net',
        senderPhoneNumber: '628222222222',
        isGroup: true,
        isBotMentioned: true,
        text: 'cuaca CityB',
      }),
    );

    await pB;
    releaseChatA();
    await pA;

    assert.equal(sent.length, 2);
    const replyA = sent.find((m) => m.chatId === '120363000000000001@g.us');
    const replyB = sent.find((m) => m.chatId === '120363000000000002@g.us');
    assert.ok(replyA && replyB);
    assert.match(replyA.text, /CityA/);
    assert.doesNotMatch(replyA.text, /CityB/);
    assert.match(replyB.text, /CityB/);
    assert.doesNotMatch(replyB.text, /CityA/);
  });

  it('enforces DM allowlist on "!" commands while always allowing owner', async () => {
    const sent: Array<{ chatId: string; text: string }> = [];
    const registry = new CommandRegistry();
    registry.register(
      {
        name: 'ping',
        description: 'ping',
        permission: 'public',
        execute: async (ctx) => {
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
      allowedDmNumbers: ['628222222222'],
      chatModeEnabled: true,
      gateway: makeMockGateway(sent),
      ownerAuth: new OwnerAuthService({ ownerNumbers: ['628111111111'], ownerLids: [] }),
      registry,
      logger: createLogger('silent', false),
    });

    // Stranger DM with "!" -> ignored
    await handler.handle(
      makeMsg({
        chatId: '628999999999@s.whatsapp.net',
        senderId: '628999999999@s.whatsapp.net',
        senderPhoneNumber: '628999999999',
        text: '!ping',
      }),
    );
    assert.equal(sent.length, 0);

    // Allowed DM with "!" -> allowed
    await handler.handle(
      makeMsg({
        chatId: '628222222222@s.whatsapp.net',
        senderId: '628222222222@s.whatsapp.net',
        senderPhoneNumber: '628222222222',
        text: '!ping',
      }),
    );
    assert.equal(sent.length, 1);

    // Owner DM with "!" -> always allowed (even when not in ALLOWED_DM_NUMBERS)
    await handler.handle(
      makeMsg({
        chatId: '628111111111@s.whatsapp.net',
        senderId: '628111111111@s.whatsapp.net',
        senderPhoneNumber: '628111111111',
        text: '!ping',
      }),
    );
    assert.equal(sent.length, 2);
  });

  it('allows only owner to run !groupid/!gid in non-allowlisted groups without opening other access', async () => {
    const sent: Array<{ chatId: string; text: string }> = [];
    const registry = new CommandRegistry();
    registry.register(
      {
        name: 'ping',
        description: 'ping',
        permission: 'public',
        execute: async (ctx) => {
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
      allowedGroupIds: [],
      chatModeEnabled: true,
      gateway: makeMockGateway(sent),
      ownerAuth: new OwnerAuthService({ ownerNumbers: ['628111111111'], ownerLids: [] }),
      registry,
      logger: createLogger('silent', false),
    });

    const unlistedGroup = '120363888888888888@g.us';

    // Non-owner !groupid -> ignored
    await handler.handle(
      makeMsg({
        chatId: unlistedGroup,
        senderId: '628222222222@s.whatsapp.net',
        senderPhoneNumber: '628222222222',
        isGroup: true,
        text: '!groupid',
      }),
    );
    assert.equal(sent.length, 0);

    // Owner !ping -> still blocked in unlisted group
    await handler.handle(
      makeMsg({
        chatId: unlistedGroup,
        senderId: '628111111111@s.whatsapp.net',
        senderPhoneNumber: '628111111111',
        isGroup: true,
        text: '!ping',
      }),
    );
    assert.equal(sent.length, 0);

    // Owner !groupid -> returns group ID + env hint
    await handler.handle(
      makeMsg({
        chatId: unlistedGroup,
        senderId: '628111111111@s.whatsapp.net',
        senderPhoneNumber: '628111111111',
        isGroup: true,
        text: '!groupid',
      }),
    );
    assert.equal(sent.length, 1);
    assert.match(sent[0]!.text, /120363888888888888@g\.us/);
    assert.match(sent[0]!.text, /ALLOWED_GROUP_IDS/);

    // Owner !gid alias also works
    await handler.handle(
      makeMsg({
        chatId: unlistedGroup,
        senderId: '628111111111@s.whatsapp.net',
        senderPhoneNumber: '628111111111',
        isGroup: true,
        text: '!gid',
      }),
    );
    assert.equal(sent.length, 2);
  });

  it('blocks automation, group events, and passive XP outside allowlist', async () => {
    const sent: Array<{ chatId: string; text: string }> = [];
    const repos = createInMemoryRepositories();
    const allowedGroup = '120363012345678901@g.us';
    const unlistedGroup = '120363777777777777@g.us';

    await repos.groupSettings.upsertSettings(unlistedGroup, {
      welcomeEnabled: true,
      eventsEnabled: true,
    });
    await repos.groupSettings.upsertSettings(allowedGroup, {
      welcomeEnabled: true,
      eventsEnabled: true,
    });

    const groupEvents = new GroupEventHandler({
      gateway: makeMockGateway(sent),
      groupSettingsRepository: repos.groupSettings,
      allowedGroupIds: [allowedGroup],
      logger: createLogger('silent', false),
    });

    await groupEvents.handleParticipantsUpdate({
      chatId: unlistedGroup,
      action: 'add',
      participants: ['628222222222@s.whatsapp.net'],
    });
    await groupEvents.handleGroupUpdate({
      chatId: unlistedGroup,
      subject: 'New Name',
    });
    assert.equal(sent.length, 0);

    await groupEvents.handleParticipantsUpdate({
      chatId: allowedGroup,
      action: 'add',
      participants: ['628222222222@s.whatsapp.net'],
    });
    assert.equal(sent.length, 1);

    let automationCalls = 0;
    const mockAutomation = {
      processNonCommand: async () => {
        automationCalls++;
      },
    } as unknown as AutomationEngine;

    const registry = new CommandRegistry();
    registry.register(
      {
        name: 'ping',
        description: 'ping',
        permission: 'public',
        execute: async (ctx) => {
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
      allowedGroupIds: [allowedGroup],
      chatModeEnabled: true,
      gateway: makeMockGateway(sent),
      ownerAuth: new OwnerAuthService({ ownerNumbers: ['628111111111'], ownerLids: [] }),
      registry,
      userRepository: repos.users,
      progressionRepository: repos.progression,
      inventoryRepository: repos.inventory,
      achievementRepository: repos.achievements,
      rpgRepository: repos.rpg,
      automationEngine: mockAutomation,
      logger: createLogger('silent', false),
    });

    // Unlisted group non-command & !ping -> zero automation calls, zero XP
    await handler.handle(
      makeMsg({
        chatId: unlistedGroup,
        senderId: '628222222222@s.whatsapp.net',
        senderPhoneNumber: '628222222222',
        isGroup: true,
        text: 'halo automation',
      }),
    );
    await handler.handle(
      makeMsg({
        chatId: unlistedGroup,
        senderId: '628222222222@s.whatsapp.net',
        senderPhoneNumber: '628222222222',
        isGroup: true,
        text: '!ping',
      }),
    );
    assert.equal(automationCalls, 0);
    assert.equal((await repos.progression.getLeaderboard(10)).length, 0);

    // Owner !groupid in unlisted group -> also grants zero XP
    await handler.handle(
      makeMsg({
        chatId: unlistedGroup,
        senderId: '628111111111@s.whatsapp.net',
        senderPhoneNumber: '628111111111',
        isGroup: true,
        text: '!groupid',
      }),
    );
    assert.equal((await repos.progression.getLeaderboard(10)).length, 0);

    // Allowed group non-command -> reaches automationEngine
    await handler.handle(
      makeMsg({
        chatId: allowedGroup,
        senderId: '628222222222@s.whatsapp.net',
        senderPhoneNumber: '628222222222',
        isGroup: true,
        text: 'halo automation',
      }),
    );
    assert.equal(automationCalls, 1);
  });

  it('replies briefly instead of silently dropping a concurrent chat message from the same sender', async () => {
    const sent: Array<{ chatId: string; text: string }> = [];
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let firstStarted!: () => void;
    const firstStartedPromise = new Promise<void>((resolve) => {
      firstStarted = resolve;
    });

    const aiRouter = makeMockAiRouter(async () => {
      firstStarted();
      await firstGate;
      return {
        text: JSON.stringify({ intent: 'chat', reply: 'Selesai nih!' }),
        provider: 'groq',
        model: 'mock',
        latencyMs: 1,
      };
    });

    const handler = new MessageHandler({
      prefix: '!',
      botName: 'NOVA',
      startedAt: new Date(),
      allowSelfMessages: false,
      dedupCacheSize: 50,
      allowedDmNumbers: ['628222222222'],
      chatModeEnabled: true,
      gateway: makeMockGateway(sent),
      ownerAuth: new OwnerAuthService({ ownerNumbers: ['628111111111'], ownerLids: [] }),
      registry: new CommandRegistry(),
      aiRouter,
      logger: createLogger('silent', false),
    });

    const sender = {
      chatId: '628222222222@s.whatsapp.net',
      senderId: '628222222222@s.whatsapp.net',
      senderPhoneNumber: '628222222222',
    };

    const p1 = handler.handle(makeMsg({ ...sender, id: 'c1', text: 'pesan pertama' }));
    await firstStartedPromise;
    await handler.handle(makeMsg({ ...sender, id: 'c2', text: 'pesan kedua' }));
    releaseFirst();
    await p1;

    assert.equal(sent.length, 2);
    assert.ok(sent.some((m) => /masih gua proses/i.test(m.text)));
    assert.ok(sent.some((m) => /Selesai nih!/i.test(m.text)));
  });

  it('parses pagi/siang/sore/malam/subuh, edge 12 hours, and rolls past times to tomorrow in WIB', () => {
    const noon = makeWibDate(2026, 5, 10, 12, 0, 0);
    const late = makeWibDate(2026, 5, 10, 20, 30, 0);

    const besokMalam = parseSmartReminderInput('besok jam 9 malam beli beras', noon);
    assert.ok(besokMalam);
    assert.equal(getWibDateParts(besokMalam.runAt).dateStr, '2026-05-11');
    assert.equal(getWibDateParts(besokMalam.runAt).timeStr, '21:00');
    assert.equal(besokMalam.message, 'beli beras');

    const jam7MalamToday = parseSmartReminderInput('jam 7 malam rapat', noon);
    assert.ok(jam7MalamToday);
    assert.equal(getWibDateParts(jam7MalamToday.runAt).dateStr, '2026-05-10');
    assert.equal(getWibDateParts(jam7MalamToday.runAt).timeStr, '19:00');
    assert.equal(jam7MalamToday.message, 'rapat');

    const jam7MalamPassed = parseSmartReminderInput('jam 7 malam rapat', late);
    assert.ok(jam7MalamPassed);
    assert.equal(getWibDateParts(jam7MalamPassed.runAt).dateStr, '2026-05-11');
    assert.equal(getWibDateParts(jam7MalamPassed.runAt).timeStr, '19:00');
    assert.equal(jam7MalamPassed.message, 'rapat');

    const midnight = parseSmartReminderInput('jam 12 malam tidur', noon);
    assert.ok(midnight);
    assert.equal(getWibDateParts(midnight.runAt).dateStr, '2026-05-11');
    assert.equal(getWibDateParts(midnight.runAt).timeStr, '00:00');
    assert.equal(midnight.message, 'tidur');

    const morning = makeWibDate(2026, 5, 10, 9, 0, 0);
    const jam12Siang = parseSmartReminderInput('jam 12 siang makan', morning);
    assert.ok(jam12Siang);
    assert.equal(getWibDateParts(jam12Siang.runAt).dateStr, '2026-05-10');
    assert.equal(getWibDateParts(jam12Siang.runAt).timeStr, '12:00');
    assert.equal(jam12Siang.message, 'makan');

    const nantiJam8 = parseSmartReminderInput('nanti jam 8 malam ngopi', noon);
    assert.ok(nantiJam8);
    assert.equal(getWibDateParts(nantiJam8.runAt).dateStr, '2026-05-10');
    assert.equal(getWibDateParts(nantiJam8.runAt).timeStr, '20:00');
    assert.equal(nantiJam8.message, 'ngopi');

    // "jam 1/2/3 malam" = dini hari (01:00 / 02:00 / 03:00 WIB), bukan siang
    const jam1Malam = parseSmartReminderInput('jam 1 malam sahur', noon);
    assert.ok(jam1Malam);
    assert.equal(getWibDateParts(jam1Malam.runAt).dateStr, '2026-05-11');
    assert.equal(getWibDateParts(jam1Malam.runAt).timeStr, '01:00');
    assert.equal(jam1Malam.message, 'sahur');

    const jam2Malam = parseSmartReminderInput('jam 2 malam belajar', noon);
    assert.ok(jam2Malam);
    assert.equal(getWibDateParts(jam2Malam.runAt).dateStr, '2026-05-11');
    assert.equal(getWibDateParts(jam2Malam.runAt).timeStr, '02:00');
    assert.equal(jam2Malam.message, 'belajar');

    const jam3Malam = parseSmartReminderInput('jam 3 malam tahajud', noon);
    assert.ok(jam3Malam);
    assert.equal(getWibDateParts(jam3Malam.runAt).dateStr, '2026-05-11');
    assert.equal(getWibDateParts(jam3Malam.runAt).timeStr, '03:00');
    assert.equal(jam3Malam.message, 'tahajud');

    // Trailing day word after time: "jam 7 malam besok futsal" == "besok jam 7 malam futsal"
    const timeThenDay = parseSmartReminderInput('jam 7 malam besok futsal', noon);
    const dayThenTime = parseSmartReminderInput('besok jam 7 malam futsal', noon);
    assert.ok(timeThenDay && dayThenTime);
    assert.equal(timeThenDay.runAt.getTime(), dayThenTime.runAt.getTime());
    assert.equal(getWibDateParts(timeThenDay.runAt).dateStr, '2026-05-11');
    assert.equal(getWibDateParts(timeThenDay.runAt).timeStr, '19:00');
    assert.equal(timeThenDay.message, 'futsal');
    assert.equal(dayThenTime.message, 'futsal');
  });

  it('remembers pending ambiguous reminder per chat+sender and resolves on "malam" reply', async () => {
    const sent: Array<{ chatId: string; text: string }> = [];
    const seenArgs: string[] = [];
    const registry = new CommandRegistry();
    registry.register(
      {
        name: 'sremind',
        description: 'sremind',
        permission: 'public',
        execute: async (ctx) => {
          seenArgs.push(ctx.command.rawArgs);
          const parsed = parseSmartReminderInput(ctx.command.rawArgs, makeWibDate(2026, 5, 10, 12, 0, 0));
          assert.ok(parsed);
          const wib = getWibDateParts(parsed.runAt);
          await ctx.reply(`${wib.dateStr} ${wib.timeStr} WIB | ${parsed.message}`);
        },
      },
      'smart-productivity',
    );

    let aiCalls = 0;
    const aiRouter = makeMockAiRouter(async () => {
      aiCalls++;
      return {
        text: JSON.stringify({ intent: 'reminder', when: 'jam 7', text: 'rapat' }),
        provider: 'groq',
        model: 'mock',
        latencyMs: 1,
      };
    });

    const handler = new MessageHandler({
      prefix: '!',
      botName: 'NOVA',
      startedAt: new Date(),
      allowSelfMessages: false,
      dedupCacheSize: 50,
      allowedGroupIds: ['120363012345678901@g.us'],
      allowedDmNumbers: ['628222222222', '628333333333'],
      chatModeEnabled: true,
      gateway: makeMockGateway(sent),
      ownerAuth: new OwnerAuthService({ ownerNumbers: ['628111111111'], ownerLids: [] }),
      registry,
      aiRouter,
      logger: createLogger('silent', false),
    });

    const userA = {
      chatId: '120363012345678901@g.us',
      senderId: '628222222222@s.whatsapp.net',
      senderPhoneNumber: '628222222222',
      isGroup: true,
      isBotMentioned: true,
    };

    // 1. User A asks ambiguous "jam 7 rapat" -> bot asks pagi/malam
    await handler.handle(makeMsg({ ...userA, id: 'r1', text: 'ingetin jam 7 rapat' }));
    assert.equal(aiCalls, 1);
    assert.match(sent[0]!.text, /Jam 7 pagi atau jam 7 malam/i);

    // 2. User B replies "pagi" -> does NOT steal User A's pending reminder
    await handler.handle(
      makeMsg({
        chatId: '120363012345678901@g.us',
        senderId: '628333333333@s.whatsapp.net',
        senderPhoneNumber: '628333333333',
        isGroup: true,
        isBotMentioned: true,
        id: 'r2',
        text: 'pagi',
      }),
    );
    assert.equal(seenArgs.length, 0);

    // 3. User A replies "malam" -> resolves directly without extra AI call & creates 19:00 WIB "rapat"
    const callsBefore = aiCalls;
    await handler.handle(makeMsg({ ...userA, id: 'r3', text: 'malam' }));
    assert.equal(aiCalls, callsBefore);
    assert.equal(seenArgs.length, 1);
    assert.equal(seenArgs[0], 'jam 7 malam rapat');
    assert.equal(sent.at(-1)!.text, '2026-05-10 19:00 WIB | rapat');
  });

  it('builds dynamic feature catalog prompt excluding disabled plugins and owner commands for non-owners', () => {
    const registry = new CommandRegistry();
    registry.register(
      { name: 'ig', aliases: ['instagram'], description: 'Download IG', permission: 'public', execute: async () => {} },
      'downloader',
    );
    registry.register(
      { name: 'restart', description: 'Restart bot', permission: 'owner', execute: async () => {} },
      'system',
    );
    registry.register(
      { name: 'secret', description: 'Disabled plugin cmd', permission: 'public', execute: async () => {} },
      'disabled-plugin',
    );

    const enabled = new Set(['downloader', 'system']);
    const userCatalog = buildFeatureCatalogPrompt({
      allRegistered: registry.list(),
      enabledPluginNames: enabled,
      isOwner: false,
      prefix: '!',
    });
    assert.match(userCatalog, /!ig/);
    assert.doesNotMatch(userCatalog, /!restart/);
    assert.doesNotMatch(userCatalog, /!secret/);

    const ownerCatalog = buildFeatureCatalogPrompt({
      allRegistered: registry.list(),
      enabledPluginNames: enabled,
      isOwner: true,
      prefix: '!',
    });
    assert.match(ownerCatalog, /!ig/);
    assert.match(ownerCatalog, /!restart/);
    assert.doesNotMatch(ownerCatalog, /!secret/);
  });

  it('supports download intent (!dl <url>), clarifies missing link, and injects !ig catalog for "gimana download video ig"', async () => {
    const missingLink = buildSafeCommandFromIntent({ intent: 'download' }, '!', false);
    assert.ok(missingLink && 'clarifyText' in missingLink);

    const validIg = buildSafeCommandFromIntent(
      { intent: 'download', url: 'https://www.instagram.com/reel/ABC123/' },
      '!',
      true,
    );
    assert.deepEqual(validIg, {
      commandText: '!dl https://www.instagram.com/reel/ABC123/',
      featureLabel: 'download',
    });

    const validTt = buildSafeCommandFromIntent(
      { intent: 'download', url: 'https://vt.tiktok.com/ZS123/' },
      '!',
      false,
    );
    assert.deepEqual(validTt, {
      commandText: '!dl https://vt.tiktok.com/ZS123/',
      featureLabel: 'download',
    });

    // Shared persona enforces gua/lu & forbids "Maaf, saya hanyalah AI"
    assert.match(NOVA_BASE_PERSONA_PROMPT, /gua\/lu/i);
    assert.match(NOVA_BASE_PERSONA_PROMPT, /Maaf, saya hanyalah AI/i);
    assert.match(NOVA_BASE_PERSONA_PROMPT, /pihak ketiga/i);

    const sent: Array<{ chatId: string; text: string }> = [];
    let seenSystemPrompt = '';
    const registry = new CommandRegistry();
    registry.register(
      { name: 'ig', aliases: ['instagram'], description: 'Download IG', permission: 'public', execute: async () => {} },
      'downloader',
    );
    registry.register(
      { name: 'dl', description: 'Auto download', permission: 'public', execute: async (ctx) => { await ctx.reply(`DL ${ctx.command.rawArgs}`); } },
      'downloader',
    );
    registry.register(
      { name: 'backup', description: 'Backup bot', permission: 'owner', execute: async () => {} },
      'system',
    );

    const aiRouter = makeMockAiRouter(async (req) => {
      seenSystemPrompt = req.systemPrompt ?? '';
      return {
        text: JSON.stringify({
          intent: 'chat',
          reply: 'Tinggal pakai `!ig <link>` atau `!dl <link>`, nggak perlu situs luar.',
        }),
        provider: 'groq',
        model: 'mock',
        latencyMs: 1,
      };
    });

    const handler = new MessageHandler({
      prefix: '!',
      botName: 'NOVA',
      startedAt: new Date(),
      allowSelfMessages: false,
      dedupCacheSize: 50,
      allowedDmNumbers: ['628222222222'],
      chatModeEnabled: true,
      gateway: makeMockGateway(sent),
      ownerAuth: new OwnerAuthService({ ownerNumbers: ['628111111111'], ownerLids: [] }),
      registry,
      pluginController: {
        listPlugins: () => [
          { name: 'downloader', version: '1.0.0', description: 'dl', state: 'enabled', protected: false, commands: ['ig', 'dl'] },
          { name: 'system', version: '1.0.0', description: 'sys', state: 'enabled', protected: true, commands: ['backup'] },
        ],
        enablePlugin: async () => true,
        disablePlugin: async () => true,
        getPlugin: () => undefined,
      },
      aiRouter,
      logger: createLogger('silent', false),
    });

    await handler.handle(
      makeMsg({
        chatId: '628222222222@s.whatsapp.net',
        senderId: '628222222222@s.whatsapp.net',
        senderPhoneNumber: '628222222222',
        text: 'gimana download video ig',
      }),
    );

    assert.match(seenSystemPrompt, /KATALOG FITUR AKTIF BOT/);
    assert.match(seenSystemPrompt, /!ig/);
    assert.doesNotMatch(seenSystemPrompt, /!backup/);
    assert.match(sent[0]!.text, /!ig/);
    assert.doesNotMatch(sent[0]!.text, /savefrom|snaptik|igram/i);
  });
});
