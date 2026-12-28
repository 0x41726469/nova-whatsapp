import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  AutomationEngine,
  isValidWibHoursRange,
  isWithinWibHours,
  matchesSafeRule,
  renderAutomationTemplate,
} from '../src/core/automation-engine.js';
import { CommandRegistry } from '../src/core/command-registry.js';
import { createInMemoryRepositories } from '../src/core/memory-repositories.js';
import { MessageHandler } from '../src/core/message-handler.js';
import { OwnerAuthService } from '../src/core/owner-auth.js';
import { PluginManager } from '../src/core/plugin-manager.js';
import { ReminderScheduler } from '../src/core/scheduler.js';
import type {
  CommandLogger,
  GatewayStatus,
  MessagingGateway,
  NormalizedMessage,
} from '../src/core/types.js';
import { makeWibDate } from '../src/core/wib-time.js';
import { permissionMiddleware } from '../src/middleware/builtin.js';
import { automationPlugin } from '../src/plugins/automation/index.js';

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

function createMockGateway(options?: {
  adminsByGroup?: Record<string, string[]>;
}): {
  gateway: MessagingGateway;
  sent: Array<{ chatId: string; text: string }>;
  reactions: Array<{ chatId: string; messageId: string; emoji: string }>;
} {
  const sent: Array<{ chatId: string; text: string }> = [];
  const reactions: Array<{ chatId: string; messageId: string; emoji: string }> = [];
  const adminsByGroup = options?.adminsByGroup ?? {};

  const gateway: MessagingGateway = {
    start: async () => {},
    stop: async () => {},
    sendText: async (chatId, text) => {
      sent.push({ chatId, text });
      return `bot-msg-${sent.length}`;
    },
    sendReaction: async (chatId, target, emoji) => {
      reactions.push({ chatId, messageId: target.id, emoji });
    },
    getGroupInfo: async (chatId) => {
      const admins = adminsByGroup[chatId] ?? [];
      return {
        id: chatId,
        subject: 'Test Group',
        participants: admins.map((jid) => ({ id: jid, admin: 'admin' })),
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
  return { gateway, sent, reactions };
}

function makeMsg(
  userNum: string,
  text: string,
  opts?: {
    isGroup?: boolean;
    chatId?: string;
    isFromMe?: boolean;
    mentions?: string[];
  },
): NormalizedMessage {
  const isGroup = opts?.isGroup ?? false;
  return {
    id: `msg-${Math.random().toString(36).slice(2, 10)}`,
    chatId: opts?.chatId ?? (isGroup ? '120363000111@g.us' : `${userNum}@s.whatsapp.net`),
    senderId: `${userNum}@s.whatsapp.net`,
    senderPhoneNumber: userNum,
    senderLid: null,
    senderName: `User ${userNum}`,
    text,
    isGroup,
    isFromMe: opts?.isFromMe ?? false,
    timestamp: Date.now(),
    ...(opts?.mentions ? { mentions: opts.mentions } : {}),
  };
}

describe('Phase 12A — AutomationEngine Core & Anti-Loop / Anti-ReDoS', () => {
  it('validates and evaluates WIB hours including overnight ranges (22:00-07:00)', () => {
    assert.equal(isValidWibHoursRange('22:00-07:00'), true);
    assert.equal(isValidWibHoursRange('09:00-17:30'), true);
    assert.equal(isValidWibHoursRange('25:00-07:00'), false);
    assert.equal(isValidWibHoursRange('bad'), false);

    assert.equal(isWithinWibHours('22:00-07:00', makeWibDate(2026, 5, 10, 23, 30)), true);
    assert.equal(isWithinWibHours('22:00-07:00', makeWibDate(2026, 5, 11, 6, 45)), true);
    assert.equal(isWithinWibHours('22:00-07:00', makeWibDate(2026, 5, 11, 12, 0)), false);
    assert.equal(isWithinWibHours('09:00-17:00', makeWibDate(2026, 5, 11, 10, 0)), true);
    assert.equal(isWithinWibHours('09:00-17:00', makeWibDate(2026, 5, 11, 18, 0)), false);
  });

  it('treats regex metacharacters like (a+)+$ as safe literal strings (anti-ReDoS)', () => {
    const evilPattern = '(a+)+$';
    assert.equal(matchesSafeRule('hello (a+)+$ world', 'contains', evilPattern), true);
    assert.equal(matchesSafeRule('aaaaaaaaaaaaaaaaaaaaaaaaaaaa!', 'contains', evilPattern), false);
    assert.equal(matchesSafeRule('(a+)+$', 'exact', evilPattern), true);
    assert.equal(matchesSafeRule('prefix (a+)+$ suffix', 'word', evilPattern), true);
    assert.equal(matchesSafeRule('prefix(a+)+$suffix', 'word', evilPattern), false);
  });

  it('blocks fromMe, status@broadcast, and prefixed commands from triggering AutomationEngine', async () => {
    const repos = createInMemoryRepositories();
    const { gateway, sent } = createMockGateway();
    const user = await repos.users.upsertMinimalUser({
      phoneNumber: '628111',
      lid: null,
      displayName: 'Owner',
    });
    assert.ok(user);

    const rule = await repos.autoReplyRules.createRule({
      shortId: 'ar1',
      scopeChatId: '__global__',
      createdBy: user.id,
      name: 'all',
      matchMode: 'always',
      triggerText: null,
      responseText: 'Auto reply triggered',
      cooldownSec: 30,
      activeHoursWib: null,
    });
    await repos.autoReplyRules.setEnabled('__global__', rule.shortId, true);

    const engine = new AutomationEngine({
      commandPrefix: '!',
      gateway,
      autoReplyRules: repos.autoReplyRules,
      keywordTriggers: repos.keywordTriggers,
      logger: createSilentLogger(),
    });

    assert.equal(await engine.processNonCommand(makeMsg('628222', 'halo', { isFromMe: true })), false);
    assert.equal(
      await engine.processNonCommand(makeMsg('628222', 'halo', { chatId: 'status@broadcast' })),
      false,
    );
    assert.equal(await engine.processNonCommand(makeMsg('628222', '!ping')), false);
    assert.equal(sent.length, 0);

    // normal message -> triggers once, then blocked by cooldown
    assert.equal(await engine.processNonCommand(makeMsg('628222', 'halo')), true);
    assert.equal(sent.length, 1);
    assert.equal(await engine.processNonCommand(makeMsg('628222', 'halo lagi')), false);
    assert.equal(sent.length, 1);
  });

  it('enforces hourly chat rate cap across rules', async () => {
    const repos = createInMemoryRepositories();
    const { gateway, sent } = createMockGateway();
    const user = await repos.users.upsertMinimalUser({
      phoneNumber: '628111',
      lid: null,
      displayName: 'Owner',
    });
    assert.ok(user);

    const t1 = await repos.keywordTriggers.createTrigger({
      shortId: 'tr1',
      chatId: '628222@s.whatsapp.net',
      createdBy: user.id,
      keyword: 'ping1',
      matchMode: 'contains',
      actionType: 'reply',
      actionValue: 'pong1',
      cooldownSec: 0,
    });
    await repos.keywordTriggers.setEnabled('628222@s.whatsapp.net', t1.shortId, true);

    const t2 = await repos.keywordTriggers.createTrigger({
      shortId: 'tr2',
      chatId: '628222@s.whatsapp.net',
      createdBy: user.id,
      keyword: 'ping2',
      matchMode: 'contains',
      actionType: 'reply',
      actionValue: 'pong2',
      cooldownSec: 0,
    });
    await repos.keywordTriggers.setEnabled('628222@s.whatsapp.net', t2.shortId, true);

    const engine = new AutomationEngine({
      commandPrefix: '!',
      gateway,
      autoReplyRules: repos.autoReplyRules,
      keywordTriggers: repos.keywordTriggers,
      logger: createSilentLogger(),
      maxTriggersPerHourPerChat: 1,
    });

    assert.equal(await engine.processNonCommand(makeMsg('628222', 'ping1')), true);
    assert.equal(await engine.processNonCommand(makeMsg('628222', 'ping2')), false);
    assert.equal(sent.length, 1);
    assert.equal(sent[0]?.text, 'pong1');
  });

  it('renders template placeholders cleanly', () => {
    const rendered = renderAutomationTemplate('Halo {user} di {group} jam {time}', {
      userName: 'Budi',
      groupName: 'Grup Dev',
      now: makeWibDate(2026, 5, 11, 14, 5),
    });
    assert.equal(rendered, 'Halo Budi di Grup Dev jam 14:05');
  });
});

describe('Phase 12A — Plugin Loading, Permissions, Wiring & Scheduler', () => {
  it('loads automation plugin via PluginManager.loadFromDirectory with zero command conflicts', async () => {
    const registry = new CommandRegistry();
    const manager = new PluginManager({ registry, logger: createSilentLogger() });
    await manager.loadFromDirectory(resolve('src/plugins'));
    await manager.initializeAll();

    const loaded = manager.listPlugins().find((p) => p.name === 'automation');
    assert.ok(loaded, 'automation plugin should be discovered by PluginManager');
    assert.equal(loaded.state, 'enabled');
    assert.ok(registry.resolve('schedule'));
    assert.ok(registry.resolve('autoreply'));
    assert.ok(registry.resolve('trigger'));
    assert.ok(registry.resolve('afk'));
  });

  it('restricts !schedule cross-chat JIDs to ownerOnly and sends clean scheduled_message via ReminderScheduler', async () => {
    const repos = createInMemoryRepositories();
    const { gateway, sent } = createMockGateway();
    const ownerAuth = new OwnerAuthService({ ownerNumbers: ['628111'], ownerLids: [] });
    const registry = new CommandRegistry();
    const manager = new PluginManager({ registry, logger: createSilentLogger() });
    manager.register(automationPlugin);
    await manager.initializeAll();

    const handler = new MessageHandler({
      prefix: '!',
      botName: 'NOVA',
      startedAt: new Date(),
      allowSelfMessages: false,
      dedupCacheSize: 50,
      gateway,
      ownerAuth,
      registry,
      logger: createSilentLogger(),
      middlewares: [permissionMiddleware],
      userRepository: repos.users,
      scheduledTaskRepository: repos.scheduledTasks,
      autoReplyRuleRepository: repos.autoReplyRules,
      keywordTriggerRepository: repos.keywordTriggers,
      afkStatusRepository: repos.afkStatus,
    });

    // Non-owner trying to schedule to another JID -> denied
    await handler.handle(makeMsg('628222', '!schedule 6289990001@s.whatsapp.net 2m | Halo'));
    assert.match(sent[0]?.text ?? '', /owner/i);

    // Non-owner scheduling to current chat ("here") -> allowed
    await handler.handle(makeMsg('628222', '!schedule here 2m | Pengingat lokal'));
    assert.match(sent[1]?.text ?? '', /Scheduled message dibuat/i);

    // Owner scheduling to another JID with --repeat -> allowed
    await handler.handle(makeMsg('628111', '!schedule 6289990001@s.whatsapp.net 2m | Laporan pagi --repeat daily'));
    assert.match(sent[2]?.text ?? '', /Scheduled message dibuat/i);

    const ownerUser = await repos.users.upsertMinimalUser({
      phoneNumber: '628111',
      lid: null,
      displayName: 'Owner',
    });
    assert.ok(ownerUser);
    await repos.scheduledTasks.createTask({
      userId: ownerUser.id,
      chatId: '6289990001@s.whatsapp.net',
      taskType: 'scheduled_message',
      payload: { message: 'Halo tepat waktu', recurrenceRule: 'daily' },
      runAt: new Date(Date.now() - 1000),
      recurrenceRule: 'daily',
    });

    const scheduler = new ReminderScheduler({
      taskRepository: repos.scheduledTasks,
      gateway,
      logger: createSilentLogger(),
      sendDelayMs: 0,
    });
    await scheduler.tick();

    const delivered = sent.find((item) => item.chatId === '6289990001@s.whatsapp.net');
    assert.ok(delivered, 'scheduled_message should be sent to target chat');
    assert.equal(delivered.text, 'Halo tepat waktu');
    assert.ok(!delivered.text.includes('*Reminder*'), 'scheduled_message must not include *Reminder* header');

    const ownerTasks = await repos.scheduledTasks.listActiveByUser(ownerUser.id);
    assert.ok(
      ownerTasks.some((t) => t.taskType === 'scheduled_message' && t.recurrenceRule === 'daily'),
      'recurring scheduled_message should be rescheduled',
    );
  });

  it('enforces group admin / ownerOnly on !autoreply and !trigger, and prevents alias bypass of ownerOnly', async () => {
    const repos = createInMemoryRepositories();
    const { gateway, sent } = createMockGateway({
      adminsByGroup: { '120363000111@g.us': ['628333@s.whatsapp.net'] },
    });
    const ownerAuth = new OwnerAuthService({ ownerNumbers: ['628111'], ownerLids: [] });
    const registry = new CommandRegistry();
    const manager = new PluginManager({ registry, logger: createSilentLogger() });

    registry.register({
      name: 'secretcmd',
      description: 'Owner secret test command',
      usage: '!secretcmd',
      permission: 'owner',
      execute: async (ctx) => {
        await ctx.reply('SECRET_EXECUTED');
      },
    });
    manager.register(automationPlugin);
    await manager.initializeAll();

    const engine = new AutomationEngine({
      commandPrefix: '!',
      gateway,
      autoReplyRules: repos.autoReplyRules,
      keywordTriggers: repos.keywordTriggers,
      logger: createSilentLogger(),
    });

    const handler = new MessageHandler({
      prefix: '!',
      botName: 'NOVA',
      startedAt: new Date(),
      allowSelfMessages: false,
      dedupCacheSize: 50,
      gateway,
      ownerAuth,
      registry,
      logger: createSilentLogger(),
      middlewares: [permissionMiddleware],
      userRepository: repos.users,
      autoReplyRuleRepository: repos.autoReplyRules,
      keywordTriggerRepository: repos.keywordTriggers,
      afkStatusRepository: repos.afkStatus,
      automationEngine: engine,
    });

    // Regular group member cannot add group autoreply
    await handler.handle(makeMsg('628222', '!autoreply add | salam | halo | Balas otomatis', { isGroup: true }));
    assert.match(sent.at(-1)?.text ?? '', /admin grup atau owner/i);

    // Regular user cannot add --global autoreply
    await handler.handle(makeMsg('628333', '!autoreply add | salam | halo | Balas global --global', { isGroup: true }));
    assert.match(sent.at(-1)?.text ?? '', /owner/i);

    // Group admin can add an alias trigger pointing to !secretcmd, and enable it
    await handler.handle(
      makeMsg('628333', '!trigger add exact bukasecret | alias !secretcmd', { isGroup: true }),
    );
    const addReply = sent.at(-1)?.text ?? '';
    assert.match(addReply, /Keyword trigger ditambahkan/i);
    const idMatch = /ID:\s*`?([a-z0-9]+)/i.exec(addReply);
    if (idMatch?.[1]) {
      await handler.handle(makeMsg('628333', `!trigger on ${idMatch[1]}`, { isGroup: true }));
    }

    // Non-owner triggering "bukasecret" must NOT bypass ownerOnly middleware on !secretcmd
    await handler.handle(makeMsg('628222', 'bukasecret', { isGroup: true }));
    assert.ok(
      !sent.some((m) => m.text.includes('SECRET_EXECUTED')),
      'alias trigger must not bypass ownerOnly permission',
    );
    assert.match(sent.at(-1)?.text ?? '', /owner/i);
  });

  it('handles !afk set, auto-reply when mentioned, and auto-clear on sender message', async () => {
    const repos = createInMemoryRepositories();
    const { gateway, sent } = createMockGateway();
    const ownerAuth = new OwnerAuthService({ ownerNumbers: ['628111'], ownerLids: [] });
    const registry = new CommandRegistry();
    const manager = new PluginManager({ registry, logger: createSilentLogger() });
    manager.register(automationPlugin);
    await manager.initializeAll();

    const engine = new AutomationEngine({
      commandPrefix: '!',
      gateway,
      autoReplyRules: repos.autoReplyRules,
      keywordTriggers: repos.keywordTriggers,
      logger: createSilentLogger(),
    });

    const handler = new MessageHandler({
      prefix: '!',
      botName: 'NOVA',
      startedAt: new Date(),
      allowSelfMessages: false,
      dedupCacheSize: 50,
      gateway,
      ownerAuth,
      registry,
      logger: createSilentLogger(),
      middlewares: [permissionMiddleware],
      userRepository: repos.users,
      autoReplyRuleRepository: repos.autoReplyRules,
      keywordTriggerRepository: repos.keywordTriggers,
      afkStatusRepository: repos.afkStatus,
      automationEngine: engine,
    });

    await handler.handle(makeMsg('628222', '!afk Lagi makan siang'));
    assert.match(sent.at(-1)?.text ?? '', /AFK/i);

    // Someone mentions 628222 in a group -> AFK notice sent
    await handler.handle(
      makeMsg('628444', 'woi @628222', {
        isGroup: true,
        mentions: ['628222@s.whatsapp.net'],
      }),
    );
    assert.match(sent.at(-1)?.text ?? '', /Lagi makan siang/i);

    // 628222 sends a normal message -> AFK cleared
    await handler.handle(makeMsg('628222', 'aku udah balik', { isGroup: true }));
    assert.match(sent.at(-1)?.text ?? '', /AFK/i);
  });
});
