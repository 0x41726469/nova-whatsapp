import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { CommandRegistry } from '../src/core/command-registry.js';
import { createInMemoryRepositories } from '../src/core/memory-repositories.js';
import { MessageHandler } from '../src/core/message-handler.js';
import { OwnerAuthService } from '../src/core/owner-auth.js';
import { PluginManager } from '../src/core/plugin-manager.js';
import { ProductivityScheduler } from '../src/core/productivity-scheduler.js';
import { ReminderScheduler } from '../src/core/scheduler.js';
import type {
  CommandLogger,
  GatewayStatus,
  MessagingGateway,
  NormalizedMessage,
} from '../src/core/types.js';
import {
  computeNextRecurrenceRunAt,
  getWibDateParts,
  makeWibDate,
} from '../src/core/wib-time.js';
import {
  productivityPlugin,
  validateBookmarkUrl,
} from '../src/plugins/productivity/index.js';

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

function createMockGateway(): {
  gateway: MessagingGateway;
  sent: Array<{ chatId: string; text: string }>;
} {
  const sent: Array<{ chatId: string; text: string }> = [];
  const gateway: MessagingGateway = {
    start: async () => {},
    stop: async () => {},
    sendText: async (chatId, text) => {
      sent.push({ chatId, text });
      return `msg-${sent.length}`;
    },
    onMessage: () => {},
    getStatus: (): GatewayStatus => ({
      connection: 'open',
      connectedAt: new Date(),
      reconnectAttempts: 0,
      botJid: '628000000000@s.whatsapp.net',
    }),
  };
  return { gateway, sent };
}

function makeUserMsg(
  userNum: string,
  text: string,
  isGroup = false,
): NormalizedMessage {
  return {
    id: `msg-${Math.random().toString(36).slice(2, 8)}`,
    chatId: isGroup ? '120363000111@g.us' : `${userNum}@s.whatsapp.net`,
    senderId: `${userNum}@s.whatsapp.net`,
    senderPhoneNumber: userNum,
    senderLid: null,
    senderName: `User ${userNum}`,
    text,
    isGroup,
    isFromMe: false,
    timestamp: Date.now(),
  };
}

describe('Phase 11A — WIB Recurrence Calculations', () => {
  it('computes daily, weekdays, weekly, monthly:31 in Feb, and interval anti-burst in WIB', () => {
    // 2026-01-31 09:00 WIB -> monthly:31 next should clamp to 2026-02-28 09:00 WIB
    const jan31 = makeWibDate(2026, 1, 31, 9, 0, 0);
    const nextFeb = computeNextRecurrenceRunAt('monthly:31', jan31, jan31);
    const febWib = getWibDateParts(nextFeb);
    assert.equal(febWib.dateStr, '2026-02-28');
    assert.equal(febWib.timeStr, '09:00');

    // Friday 2026-12-25 08:30 WIB -> weekdays skips Sat(26) & Sun(27) -> Mon 2026-12-28 08:30 WIB
    const fri = makeWibDate(2026, 12, 25, 8, 30, 0);
    const nextWeekday = computeNextRecurrenceRunAt('weekdays', fri, fri);
    assert.equal(getWibDateParts(nextWeekday).dateStr, '2026-12-28');
    assert.equal(getWibDateParts(nextWeekday).timeStr, '08:30');

    // weekly:0 (Sunday) from Mon 2026-12-28 10:00 WIB -> Sun 2027-01-03 10:00 WIB
    const mon = makeWibDate(2026, 12, 28, 10, 0, 0);
    const nextSun = computeNextRecurrenceRunAt('weekly:0', mon, mon);
    assert.equal(getWibDateParts(nextSun).dateStr, '2027-01-03');
    assert.equal(getWibDateParts(nextSun).weekdayIndex, 0);

    // interval:2h anti-burst when anchor was 10 days ago
    const oldAnchor = new Date(mon.getTime() - 10 * 86_400_000);
    const nextInt = computeNextRecurrenceRunAt('interval:2h', oldAnchor, mon);
    assert.ok(nextInt.getTime() > mon.getTime());
    assert.ok(nextInt.getTime() <= mon.getTime() + 2 * 3_600_000);
  });

  it('reschedules recurring tasks automatically in ReminderScheduler', async () => {
    const repos = createInMemoryRepositories();
    const mock = createMockGateway();
    await repos.scheduledTasks.createTask({
      userId: 'u1',
      chatId: '628111@s.whatsapp.net',
      taskType: 'reminder',
      payload: { message: 'Standup' },
      runAt: new Date(Date.now() - 1000),
      recurrenceRule: 'daily',
    });

    const scheduler = new ReminderScheduler({
      taskRepository: repos.scheduledTasks,
      gateway: mock.gateway,
      logger: createSilentLogger(),
    });
    const processed = await scheduler.tick();
    assert.equal(processed, 1);
    assert.match(mock.sent[0]!.text, /Recurring Reminder/);

    const active = await repos.scheduledTasks.listActiveByUser('u1');
    assert.equal(active.length, 1);
    assert.equal(active[0]!.status, 'pending');
    assert.ok(new Date(active[0]!.runAt).getTime() > Date.now());
  });
});

describe('Phase 11A — Anti-IDOR, Group Privacy, & Bookmark Validation', () => {
  it('isolates todos, notes, countdowns, and bookmarks per user and blocks !note/!briefing in groups', async () => {
    const repos = createInMemoryRepositories();
    const mock = createMockGateway();
    const registry = new CommandRegistry();
    for (const cmd of productivityPlugin.commands) {
      registry.register(cmd, productivityPlugin.name);
    }

    const handler = new MessageHandler({
      prefix: '!',
      botName: 'NOVA',
      startedAt: new Date(),
      allowSelfMessages: false,
      dedupCacheSize: 100,
      gateway: mock.gateway,
      ownerAuth: new OwnerAuthService({ ownerNumbers: [], ownerLids: [] }),
      registry,
      userRepository: repos.users,
      scheduledTaskRepository: repos.scheduledTasks,
      todoRepository: repos.todos,
      noteRepository: repos.notes,
      countdownRepository: repos.countdowns,
      pomodoroRepository: repos.pomodoros,
      dailyBriefingRepository: repos.dailyBriefings,
      bookmarkRepository: repos.bookmarks,
      logger: createSilentLogger(),
    });

    // User A creates todo and note in DM
    await handler.handle(makeUserMsg('6281111111111', '!todo add Beli kopi --p high --cat work'));
    await handler.handle(makeUserMsg('6281111111111', '!note add Rahasia | PIN 1234 #pribadi'));
    await handler.handle(makeUserMsg('6281111111111', '!bookmark add https://example.com | Example #ref'));

    const userA = await repos.users.upsertMinimalUser({
      phoneNumber: '6281111111111',
      lid: null,
      displayName: null,
      role: 'user',
    });
    const todosA = await repos.todos.listByUser(userA.id);
    const notesA = await repos.notes.listByUser(userA.id);
    const bmA = await repos.bookmarks.listByUser(userA.id);
    assert.equal(todosA.length, 1);
    assert.equal(notesA.length, 1);
    assert.equal(bmA.length, 1);

    // User B tries to done/del User A's items -> denied / not found
    await handler.handle(makeUserMsg('6282222222222', `!todo done ${todosA[0]!.shortId}`));
    assert.match(mock.sent[mock.sent.length - 1]!.text, /tidak ditemukan/);

    await handler.handle(makeUserMsg('6282222222222', `!note get ${notesA[0]!.shortId}`));
    assert.match(mock.sent[mock.sent.length - 1]!.text, /tidak ditemukan/);

    await handler.handle(makeUserMsg('6282222222222', `!bookmark del ${bmA[0]!.shortId}`));
    assert.match(mock.sent[mock.sent.length - 1]!.text, /tidak ditemukan/);

    // Group privacy enforcement for !note, !qnote, and !briefing
    await handler.handle(makeUserMsg('6281111111111', '!note list', true));
    assert.match(mock.sent[mock.sent.length - 1]!.text, /chat pribadi \(DM\)/);

    await handler.handle(makeUserMsg('6281111111111', '!qnote tes grup', true));
    assert.match(mock.sent[mock.sent.length - 1]!.text, /chat pribadi \(DM\)/);

    await handler.handle(makeUserMsg('6281111111111', '!briefing now', true));
    assert.match(mock.sent[mock.sent.length - 1]!.text, /chat pribadi \(DM\)/);

    // Dangerous bookmark schemes rejected
    assert.throws(() => validateBookmarkUrl('javascript:alert(1)'));
    assert.throws(() => validateBookmarkUrl('file:///etc/passwd'));
    assert.equal(validateBookmarkUrl('https://baileys.wiki/'), 'https://baileys.wiki/');
  });
});

describe('Phase 11A — Pomodoro State Machine, Daily Briefing Idempotency, & Plugin Discovery', () => {
  it('transitions Pomodoro work -> break -> completed and persists across scheduler re-instantiation', async () => {
    const repos = createInMemoryRepositories();
    const mock = createMockGateway();

    const t0 = new Date('2026-12-28T02:00:00.000Z');
    await repos.pomodoros.startSession({
      userId: 'u1',
      chatId: '628111@s.whatsapp.net',
      label: 'Coding',
      workMinutes: 25,
      breakMinutes: 5,
      roundsTotal: 2,
      phaseEndsAt: new Date(t0.getTime() + 25 * 60_000),
    });

    const sched1 = new ProductivityScheduler({
      countdowns: repos.countdowns,
      pomodoros: repos.pomodoros,
      dailyBriefings: repos.dailyBriefings,
      todos: repos.todos,
      scheduledTasks: repos.scheduledTasks,
      gateway: mock.gateway,
      logger: createSilentLogger(),
    });

    // Work round 1 ends -> break
    await sched1.tick(new Date(t0.getTime() + 26 * 60_000));
    assert.match(mock.sent[0]!.text, /Waktunya Istirahat/);

    // Simulate PM2 restart with a fresh ProductivityScheduler reading same repo
    const sched2 = new ProductivityScheduler({
      countdowns: repos.countdowns,
      pomodoros: repos.pomodoros,
      dailyBriefings: repos.dailyBriefings,
      todos: repos.todos,
      scheduledTasks: repos.scheduledTasks,
      gateway: mock.gateway,
      logger: createSilentLogger(),
    });

    // Break ends -> work round 2
    await sched2.tick(new Date(t0.getTime() + 32 * 60_000));
    assert.match(mock.sent[1]!.text, /Mulai Fokus Ronde 2\/2/);

    // Work round 2 ends -> completed
    await sched2.tick(new Date(t0.getTime() + 58 * 60_000));
    assert.match(mock.sent[2]!.text, /Pomodoro Selesai/);
    assert.equal(await repos.pomodoros.getActiveByUser('u1'), null);
  });

  it('sends Daily Briefing once per WIB day including early morning 00:00-06:59 WIB', async () => {
    const repos = createInMemoryRepositories();
    const mock = createMockGateway();

    await repos.dailyBriefings.upsertSettings('u1', {
      chatId: '628111@s.whatsapp.net',
      enabled: true,
      sendTimeWib: '00:30',
      includeWeatherCity: null,
    });

    const sched = new ProductivityScheduler({
      countdowns: repos.countdowns,
      pomodoros: repos.pomodoros,
      dailyBriefings: repos.dailyBriefings,
      todos: repos.todos,
      scheduledTasks: repos.scheduledTasks,
      gateway: mock.gateway,
      logger: createSilentLogger(),
    });

    // 2026-12-28 00:45 WIB (which is 2026-12-27T17:45:00Z in UTC!)
    const earlyWib = makeWibDate(2026, 12, 28, 0, 45, 0);
    const sent1 = await sched.tick(earlyWib);
    assert.equal(sent1, 1);
    assert.match(mock.sent[0]!.text, /2026-12-28/);

    // Second tick on same WIB day must NOT double-send
    const sent2 = await sched.tick(makeWibDate(2026, 12, 28, 6, 30, 0));
    assert.equal(sent2, 0);
    assert.equal(mock.sent.length, 1);
  });

  it('discovers productivity plugin via PluginManager.loadFromDirectory without command conflicts', async () => {
    const registry = new CommandRegistry();
    const pluginManager = new PluginManager({
      registry,
      logger: createSilentLogger(),
    });

    await pluginManager.loadFromDirectory(resolve('src/plugins'));
    await pluginManager.initializeAll();

    const info = pluginManager.listPlugins().find((p) => p.name === 'productivity');
    assert.ok(info, 'productivity plugin must be discovered');
    assert.equal(info.state, 'enabled');
    for (const cmd of ['rremind', 'rlist', 'rpause', 'rresume', 'rdel', 'todo', 'note', 'qnote', 'countdown', 'pomo', 'briefing', 'bookmark']) {
      assert.ok(registry.resolve(cmd), `Command ${cmd} must be registered`);
    }

    await pluginManager.shutdownAll();
  });
});
