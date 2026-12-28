import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CommandRegistry } from '../src/core/command-registry.js';
import { createInMemoryRepositories } from '../src/core/memory-repositories.js';
import { MessageHandler } from '../src/core/message-handler.js';
import { OwnerAuthService } from '../src/core/owner-auth.js';
import { PluginManager } from '../src/core/plugin-manager.js';
import { ReminderScheduler } from '../src/core/scheduler.js';
import type { CommandLogger, MessagingGateway, NormalizedMessage } from '../src/core/types.js';
import {
  DAILY_REWARD_AMOUNT,
  economyPlugin,
  resolveGachaOutcome,
  resolveSlotOutcome,
} from '../src/plugins/economy/index.js';
import { parseReminderDurationMs, reminderPlugin } from '../src/plugins/reminder/index.js';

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

function makeMessage(
  text: string,
  phoneNumber = '628111111111',
  overrides: Partial<NormalizedMessage> = {},
): NormalizedMessage {
  return {
    id: `msg-${Math.random().toString(36).slice(2)}`,
    chatId: `${phoneNumber}@s.whatsapp.net`,
    senderId: `${phoneNumber}@s.whatsapp.net`,
    senderPhoneNumber: phoneNumber,
    senderLid: null,
    senderName: `User-${phoneNumber.slice(-4)}`,
    text,
    isGroup: false,
    isFromMe: false,
    timestamp: Date.now(),
    ...overrides,
  };
}

describe('Phase 6 — Reminder Duration Parser', () => {
  it('parses valid single and combined durations', () => {
    assert.equal(parseReminderDurationMs('30s'), 30_000);
    assert.equal(parseReminderDurationMs('10m'), 600_000);
    assert.equal(parseReminderDurationMs('1h30m'), 5_400_000);
    assert.equal(parseReminderDurationMs('2d'), 172_800_000);
  });

  it('rejects invalid formats and out-of-bounds durations', () => {
    assert.throws(() => parseReminderDurationMs('10s'), /Minimum/);
    assert.throws(() => parseReminderDurationMs('91d'), /Maximum/);
    assert.throws(() => parseReminderDurationMs('abc'), /Invalid duration/);
    assert.throws(() => parseReminderDurationMs('10w'), /Invalid duration/);
    assert.throws(() => parseReminderDurationMs(''), /empty/);
  });
});

describe('Phase 6 — Economy Repository, Payouts & Concurrency', () => {
  it('enforces 24h daily cooldown, rejects negative balance, and handles atomic transfers', async () => {
    const repos = createInMemoryRepositories();
    const u1 = await repos.users.upsertMinimalUser({
      phoneNumber: '628111',
      lid: null,
      displayName: 'Alice',
      role: 'user',
    });
    const u2 = await repos.users.upsertMinimalUser({
      phoneNumber: '628222',
      lid: null,
      displayName: 'Bob',
      role: 'user',
    });
    assert.ok(u1 && u2);

    const firstClaim = await repos.wallets.claimDaily(u1.id, DAILY_REWARD_AMOUNT);
    assert.equal(firstClaim.claimed, true);
    assert.equal(firstClaim.balance, DAILY_REWARD_AMOUNT);

    const secondClaim = await repos.wallets.claimDaily(u1.id, DAILY_REWARD_AMOUNT);
    assert.equal(secondClaim.claimed, false);
    assert.equal(secondClaim.balance, DAILY_REWARD_AMOUNT);

    await assert.rejects(
      () =>
        repos.wallets.transact({
          userId: u1.id,
          amount: -(DAILY_REWARD_AMOUNT + 1),
          txType: 'debit',
          reason: 'Overdraw',
        }),
      /Insufficient balance/,
    );

    await assert.rejects(
      () => repos.wallets.transfer({ fromUserId: u1.id, toUserId: u1.id, amount: 10 }),
      /yourself/,
    );

    const transferRes = await repos.wallets.transfer({
      fromUserId: u1.id,
      toUserId: u2.id,
      amount: 50,
    });
    assert.equal(transferRes.fromBalance, DAILY_REWARD_AMOUNT - 50);
    assert.equal(transferRes.toBalance, 50);
  });

  it('computes gacha and slot payouts accurately', () => {
    assert.equal(resolveGachaOutcome(100, 10).payout, 0);
    assert.equal(resolveGachaOutcome(100, 50).payout, 120);
    assert.equal(resolveGachaOutcome(100, 90).payout, 200);
    assert.equal(resolveGachaOutcome(100, 96).payout, 300);
    assert.equal(resolveGachaOutcome(100, 99).payout, 500);

    assert.equal(resolveSlotOutcome(100, ['7️⃣', '7️⃣', '7️⃣']).payout, 1000);
    assert.equal(resolveSlotOutcome(100, ['💎', '💎', '💎']).payout, 500);
    assert.equal(resolveSlotOutcome(100, ['🍒', '🍒', '🍒']).payout, 300);
    assert.equal(resolveSlotOutcome(100, ['🍒', '🍒', '🍋']).payout, 150);
    assert.equal(resolveSlotOutcome(100, ['🍒', '🍋', '🍇']).payout, 0);
  });

  it('prevents negative balance when !gacha / !slot are invoked concurrently', async () => {
    const repos = createInMemoryRepositories();
    const replies: string[] = [];
    const registry = new CommandRegistry();
    const manager = new PluginManager({ registry, logger: createNoopLogger() });
    manager.register(economyPlugin);
    await manager.initializeAll();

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
          replies.push(text);
          return 'id';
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
      walletRepository: repos.wallets,
      logger: createNoopLogger(),
    });

    await handler.handle(makeMessage('!daily', '628333'));
    await Promise.all([
      handler.handle(makeMessage('!gacha 100', '628333')),
      handler.handle(makeMessage('!gacha 100', '628333')),
      handler.handle(makeMessage('!slot 100', '628333')),
    ]);

    const user = await repos.users.findByIdentity('628333', null);
    assert.ok(user);
    const wallet = await repos.wallets.getWallet(user.id);
    assert.ok(wallet.balance >= 0);
  });
});

describe('Phase 6 — ReminderScheduler & Ownership Cancel', () => {
  it('claims due reminders once without duplicates on parallel ticks and handles send failures', async () => {
    const repos = createInMemoryRepositories();
    const sentMessages: Array<{ chatId: string; text: string }> = [];
    let shouldFail = false;

    const gateway: MessagingGateway = {
      async start() {},
      async stop() {},
      async sendText(chatId, text) {
        if (shouldFail) {
          throw new Error('WA network error');
        }
        sentMessages.push({ chatId, text });
        return 'sent-1';
      },
      onMessage() {},
      getStatus: () => ({
        connection: 'open',
        connectedAt: new Date(),
        reconnectAttempts: 0,
        botJid: 'bot@s.whatsapp.net',
      }),
    };

    const u1 = await repos.users.upsertMinimalUser({
      phoneNumber: '628444',
      lid: null,
      displayName: 'Dan',
      role: 'user',
    });
    assert.ok(u1);

    const dueTask = await repos.scheduledTasks.createTask({
      userId: u1.id,
      chatId: '628444@s.whatsapp.net',
      taskType: 'reminder',
      payload: { message: 'Stretch!' },
      runAt: new Date(Date.now() - 1000),
    });

    const scheduler = new ReminderScheduler({
      taskRepository: repos.scheduledTasks,
      gateway,
      logger: createNoopLogger(),
      sendDelayMs: 0,
    });

    const [count1, count2] = await Promise.all([scheduler.tick(), scheduler.tick()]);
    assert.equal(count1 + count2, 1);
    assert.equal(sentMessages.length, 1);
    assert.match(sentMessages[0]!.text, /Stretch!/);

    const remainingActive = await repos.scheduledTasks.listActiveByUser(u1.id);
    assert.equal(remainingActive.length, 0);
    assert.ok(dueTask.id);

    // Failure case marks task failed without crashing scheduler
    shouldFail = true;
    await repos.scheduledTasks.createTask({
      userId: u1.id,
      chatId: '628444@s.whatsapp.net',
      taskType: 'reminder',
      payload: { message: 'Will fail' },
      runAt: new Date(Date.now() - 1000),
    });

    const failTickCount = await scheduler.tick();
    assert.equal(failTickCount, 0);
    assert.equal((await repos.scheduledTasks.listActiveByUser(u1.id)).length, 0);
  });

  it('prevents users from cancelling another user reminder', async () => {
    const repos = createInMemoryRepositories();
    const replies: string[] = [];
    const registry = new CommandRegistry();
    const manager = new PluginManager({ registry, logger: createNoopLogger() });
    manager.register(reminderPlugin);
    await manager.initializeAll();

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
          replies.push(text);
          return 'id';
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
      scheduledTaskRepository: repos.scheduledTasks,
      logger: createNoopLogger(),
    });

    await handler.handle(makeMessage('!remind 5m Check oven', '628555'));
    const ownerUser = await repos.users.findByIdentity('628555', null);
    assert.ok(ownerUser);
    const tasks = await repos.scheduledTasks.listActiveByUser(ownerUser.id);
    assert.equal(tasks.length, 1);
    const shortId = tasks[0]!.id.slice(0, 8);

    // Another user tries to cancel
    await handler.handle(makeMessage(`!remind cancel ${shortId}`, '628666'));
    assert.match(replies[1] ?? '', /No active pending reminder/);
    assert.equal((await repos.scheduledTasks.listActiveByUser(ownerUser.id)).length, 1);

    // Owner cancels
    await handler.handle(makeMessage(`!remind cancel ${shortId}`, '628555'));
    assert.match(replies[2] ?? '', /cancelled/i);
    assert.equal((await repos.scheduledTasks.listActiveByUser(ownerUser.id)).length, 0);
  });
});
