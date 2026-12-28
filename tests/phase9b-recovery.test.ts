import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { CommandRegistry } from '../src/core/command-registry.js';
import { ErrorNotifier } from '../src/core/error-notifier.js';
import { createInMemoryRepositories } from '../src/core/memory-repositories.js';
import { MessageHandler } from '../src/core/message-handler.js';
import { OwnerAuthService } from '../src/core/owner-auth.js';
import { ReminderScheduler } from '../src/core/scheduler.js';
import type {
  CommandContext,
  CommandLogger,
  GatewayStatus,
  MessagingGateway,
  NormalizedMessage,
} from '../src/core/types.js';
import { systemPlugin } from '../src/plugins/system/index.js';
import { acquireInstanceLock, InstanceLockError } from '../src/utils/instance-lock.js';
import { trackJob } from '../src/utils/runtime-metrics.js';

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

function createMockGateway(initialConnection: GatewayStatus['connection'] = 'open'): {
  gateway: MessagingGateway;
  sent: Array<{ chatId: string; text: string }>;
  setConnection: (c: GatewayStatus['connection']) => void;
  setShouldFail: (fail: boolean) => void;
} {
  let connection = initialConnection;
  let shouldFail = false;
  const sent: Array<{ chatId: string; text: string }> = [];

  const gateway: MessagingGateway = {
    start: async () => {},
    stop: async () => {},
    sendText: async (chatId, text) => {
      if (shouldFail) {
        throw new Error('simulated send failure');
      }
      sent.push({ chatId, text });
      return `msg-${sent.length}`;
    },
    onMessage: () => {},
    getStatus: () => ({
      connection,
      connectedAt: connection === 'open' ? new Date() : null,
      reconnectAttempts: 0,
      botJid: '628000000000@s.whatsapp.net',
    }),
  };

  return {
    gateway,
    sent,
    setConnection: (c) => {
      connection = c;
    },
    setShouldFail: (f) => {
      shouldFail = f;
    },
  };
}

describe('Phase 9B — Instance Lock', () => {
  it('acquires, detects live conflict, cleans stale PID, and releases', () => {
    const tmpDir = mkdtempSync(join(os.tmpdir(), 'nova-lock-test-'));
    const lockPath = join(tmpDir, '.nova.lock');

    try {
      const handle = acquireInstanceLock(lockPath, { pid: 1001, isPidAliveFn: () => true });
      assert.equal(existsSync(lockPath), true);
      const written = JSON.parse(readFileSync(lockPath, 'utf8')) as { pid: number };
      assert.equal(written.pid, 1001);

      assert.throws(
        () => acquireInstanceLock(lockPath, { pid: 1002, isPidAliveFn: () => true }),
        (err: unknown) => err instanceof InstanceLockError && err.message.includes('1001'),
      );

      handle.release();
      assert.equal(existsSync(lockPath), false);

      writeFileSync(lockPath, JSON.stringify({ pid: 999999, startedAt: '2025-01-01T00:00:00.000Z' }));
      const recovered = acquireInstanceLock(lockPath, { pid: 1003, isPidAliveFn: () => false });
      assert.equal(existsSync(lockPath), true);
      recovered.release();
      assert.equal(existsSync(lockPath), false);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('Phase 9B — ErrorNotifier', () => {
  it('redacts secrets, deduplicates within cooldown, and caps hourly alerts', async () => {
    const mock = createMockGateway('open');
    let now = 1_000_000;
    const notifier = new ErrorNotifier({
      gateway: mock.gateway,
      logger: createSilentLogger(),
      ownerNumbers: ['6281234567890'],
      ownerLids: [],
      enabled: true,
      cooldownMs: 60_000,
      maxPerHour: 2,
      now: () => now,
    });

    await notifier.notify('command:ai', new Error('Failed with sk-secret1234567890abcdef'));
    assert.equal(mock.sent.length, 1);
    assert.equal(mock.sent[0]!.chatId, '6281234567890@s.whatsapp.net');
    assert.equal(mock.sent[0]!.text.includes('sk-secret1234567890abcdef'), false);

    // Same signature within cooldown is suppressed
    now += 10_000;
    await notifier.notify('command:ai', new Error('Failed with sk-secret1234567890abcdef'));
    assert.equal(mock.sent.length, 1);

    // After cooldown expires, alert sends with suppressed count
    now += 65_000;
    await notifier.notify('command:ai', new Error('Failed with sk-secret1234567890abcdef'));
    assert.equal(mock.sent.length, 2);
    assert.match(mock.sent[1]!.text, /Suppressed since last: 1x/);

    // 3rd alert in same hour is blocked by maxPerHour=2
    await notifier.notify('command:other', new Error('Different error'));
    assert.equal(mock.sent.length, 2);
  });

  it('buffers offline alerts and flushes when gateway opens without throwing on failure', async () => {
    const mock = createMockGateway('disconnected');
    const notifier = new ErrorNotifier({
      gateway: mock.gateway,
      logger: createSilentLogger(),
      ownerNumbers: ['6281234567890'],
      ownerLids: [],
      enabled: true,
    });

    await notifier.notify('scheduler', new Error('Offline crash 1'));
    await notifier.notify('scheduler', new Error('Offline crash 2'));
    assert.equal(mock.sent.length, 0);

    mock.setConnection('open');
    await notifier.flushPending();
    assert.equal(mock.sent.length, 1);
    assert.match(mock.sent[0]!.text, /NOVA Buffered Error Alerts \(2\)/);

    // Fail-safe when sendText throws
    mock.setShouldFail(true);
    await assert.doesNotReject(() =>
      notifier.notify('scheduler', new Error('Another error while send fails')),
    );
  });
});

describe('Phase 9B — Stale Scheduled Task Recovery', () => {
  it('recovers stale processing tasks to pending or failed based on attempts', async () => {
    const repos = createInMemoryRepositories();
    const task1 = await repos.scheduledTasks.createTask({
      userId: 'u1',
      chatId: '6281@s.whatsapp.net',
      taskType: 'reminder',
      payload: { message: 'Task 1' },
      runAt: new Date(Date.now() - 10_000),
    });
    const task2 = await repos.scheduledTasks.createTask({
      userId: 'u1',
      chatId: '6281@s.whatsapp.net',
      taskType: 'reminder',
      payload: { message: 'Task 2' },
      runAt: new Date(Date.now() - 10_000),
    });

    // Claim both -> both become 'processing' with attempts=1
    await repos.scheduledTasks.claimDueTasks(10);

    // Make task2 hit maxAttempts=3 by simulating repeated claims
    const futureThreshold = new Date(Date.now() + 60_000).toISOString();
    const res1 = await repos.scheduledTasks.recoverStaleProcessingTasks(futureThreshold, 3);
    assert.equal(res1.recoveredPending, 2);
    assert.equal(res1.markedFailed, 0);

    // Claim again (attempts=2), recover again, claim again (attempts=3)
    await repos.scheduledTasks.claimDueTasks(10);
    await repos.scheduledTasks.recoverStaleProcessingTasks(futureThreshold, 3);
    await repos.scheduledTasks.claimDueTasks(10);

    const resMax = await repos.scheduledTasks.recoverStaleProcessingTasks(futureThreshold, 3);
    assert.equal(resMax.recoveredPending, 0);
    assert.equal(resMax.markedFailed, 2);

    const counts = await repos.scheduledTasks.getStatusCounts();
    assert.equal(counts.failed, 2);
    assert.notEqual(task1.id, task2.id);
  });

  it('runs stale recovery automatically on ReminderScheduler.start()', async () => {
    const repos = createInMemoryRepositories();
    const mock = createMockGateway('open');
    await repos.scheduledTasks.createTask({
      userId: 'u1',
      chatId: '6281@s.whatsapp.net',
      taskType: 'reminder',
      payload: { message: 'Recover me' },
      runAt: new Date(Date.now() - 60_000),
    });
    await repos.scheduledTasks.claimDueTasks(10);

    const scheduler = new ReminderScheduler({
      taskRepository: repos.scheduledTasks,
      gateway: mock.gateway,
      logger: createSilentLogger(),
      staleTimeoutMs: -60_000, // Treat any processing task as stale immediately for test
      pollIntervalMs: 60_000,
      recoveryIntervalMs: 60_000,
    });

    scheduler.start();
    await new Promise((r) => setTimeout(r, 30));
    scheduler.stop();

    const counts = await repos.scheduledTasks.getStatusCounts();
    assert.equal(counts.pending, 1);
  });
});

describe('Phase 9B — !restart Command & PM2 Ecosystem Config', () => {
  it('blocks !restart when jobs are active without --force, and triggers restart with --force', async () => {
    const restartCmd = systemPlugin.commands.find((c) => c.name === 'restart');
    assert.ok(restartCmd);

    const markerPath = resolve('.nova-restart.json');
    const replies: string[] = [];
    let restartCalledWith: string | null = null;

    const baseMessage: NormalizedMessage = {
      id: 'm1',
      chatId: '6281234567890@s.whatsapp.net',
      senderId: '6281234567890@s.whatsapp.net',
      senderPhoneNumber: '6281234567890',
      senderLid: null,
      senderName: 'Owner',
      text: '!restart',
      isGroup: false,
      isFromMe: false,
      timestamp: Date.now(),
    };

    const mock = createMockGateway('open');
    const makeCtx = (args: string[]): CommandContext => ({
      message: baseMessage,
      command: {
        name: 'restart',
        args,
        rawArgs: args.join(' '),
        prefix: '!',
      },
      isOwner: true,
      startedAt: new Date(),
      botName: 'NOVA',
      gateway: mock.gateway,
      logger: createSilentLogger(),
      requestRestart: async (chatId) => {
        restartCalledWith = chatId;
      },
      reply: async (text) => {
        replies.push(text);
      },
    });

    try {
      await trackJob('ai', async () => {
        await restartCmd.execute(makeCtx([]));
        assert.equal(restartCalledWith, null);
        assert.match(replies[0] ?? '', /--force/);

        await restartCmd.execute(makeCtx(['--force']));
        assert.equal(restartCalledWith, '6281234567890@s.whatsapp.net');
        assert.equal(existsSync(markerPath), true);
        const marker = JSON.parse(readFileSync(markerPath, 'utf8')) as { chatId: string };
        assert.equal(marker.chatId, '6281234567890@s.whatsapp.net');
      });
    } finally {
      if (existsSync(markerPath)) {
        rmSync(markerPath, { force: true });
      }
    }
  });

  it('validates ecosystem.config.cjs enforces single-instance fork mode', () => {
    const require = createRequire(import.meta.url);
    const ecosystem = require('../ecosystem.config.cjs') as {
      apps: Array<{
        name: string;
        script: string;
        instances: number;
        exec_mode: string;
        autorestart: boolean;
      }>;
    };

    assert.equal(Array.isArray(ecosystem.apps), true);
    assert.equal(ecosystem.apps.length, 1);
    const app = ecosystem.apps[0]!;
    assert.equal(app.name, 'nova-whatsapp');
    assert.equal(app.script, './dist/index.js');
    assert.equal(app.instances, 1);
    assert.equal(app.exec_mode, 'fork');
    assert.equal(app.autorestart, true);
  });

  it('wires requestRestart and errorNotifier through MessageHandler constructor to !restart', async () => {
    const markerPath = resolve('.nova-restart.json');
    const mock = createMockGateway('open');
    const registry = new CommandRegistry();
    for (const cmd of systemPlugin.commands) {
      registry.register(cmd, systemPlugin.name);
    }
    const ownerAuth = new OwnerAuthService({
      ownerNumbers: ['6281234567890'],
      ownerLids: [],
    });
    const errorNotifier = new ErrorNotifier({
      gateway: mock.gateway,
      logger: createSilentLogger(),
      ownerNumbers: ['6281234567890'],
      ownerLids: [],
      enabled: true,
    });

    let restartedChatId: string | null = null;
    const handler = new MessageHandler({
      prefix: '!',
      botName: 'NOVA',
      startedAt: new Date(),
      allowSelfMessages: false,
      dedupCacheSize: 50,
      gateway: mock.gateway,
      ownerAuth,
      registry,
      errorNotifier,
      requestRestart: async (replyChatId) => {
        restartedChatId = replyChatId;
      },
      logger: createSilentLogger(),
    });

    try {
      await handler.handle({
        id: 'restart-msg-1',
        chatId: '6281234567890@s.whatsapp.net',
        senderId: '6281234567890@s.whatsapp.net',
        senderPhoneNumber: '6281234567890',
        senderLid: null,
        senderName: 'Owner',
        text: '!restart',
        isGroup: false,
        isFromMe: false,
        timestamp: Date.now(),
      });

      assert.equal(restartedChatId, '6281234567890@s.whatsapp.net');
      assert.ok(mock.sent.some((m) => m.text.includes('NOVA akan restart sekarang')));
      assert.equal(existsSync(markerPath), true);
    } finally {
      if (existsSync(markerPath)) {
        rmSync(markerPath, { force: true });
      }
    }
  });
});
