import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import type { AIRouter } from '../src/core/ai.js';
import { CommandRegistry } from '../src/core/command-registry.js';
import { createInMemoryRepositories } from '../src/core/memory-repositories.js';
import { MessageHandler } from '../src/core/message-handler.js';
import { OwnerAuthService } from '../src/core/owner-auth.js';
import { PluginManager } from '../src/core/plugin-manager.js';
import type { CommandLogger, MessagingGateway, NormalizedMessage } from '../src/core/types.js';
import { permissionMiddleware } from '../src/middleware/builtin.js';
import { aiPlugin } from '../src/plugins/ai/index.js';
import { systemPlugin } from '../src/plugins/system/index.js';
import { LogRingBuffer, globalLogBuffer, redactSecrets } from '../src/utils/log-buffer.js';
import {
  createEncryptedSessionBackup,
  restoreEncryptedSessionBackup,
} from '../src/utils/session-backup.js';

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
  phone = '628111111111',
  overrides: Partial<NormalizedMessage> = {},
): NormalizedMessage {
  return {
    id: `msg-${Math.random().toString(36).slice(2)}`,
    chatId: `${phone}@s.whatsapp.net`,
    senderId: `${phone}@s.whatsapp.net`,
    senderPhoneNumber: phone,
    senderLid: null,
    senderName: `User-${phone.slice(-4)}`,
    text,
    isGroup: false,
    isFromMe: false,
    timestamp: Date.now(),
    ...overrides,
  };
}

describe('Phase 9A — LogRingBuffer & Secret Redaction', () => {
  it('redacts API keys, Bearer tokens, JWTs, and sensitive env values', () => {
    const raw =
      'Calling with sk-proj1234567890, AIzaSyD1234567890, tvly-abc123456, Bearer mySecretToken123, jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig123456 and custom-secret-val';
    const clean = redactSecrets(raw, ['custom-secret-val']);

    assert.equal(clean.includes('sk-proj1234567890'), false);
    assert.equal(clean.includes('AIzaSyD1234567890'), false);
    assert.equal(clean.includes('tvly-abc123456'), false);
    assert.equal(clean.includes('mySecretToken123'), false);
    assert.equal(clean.includes('eyJhbGciOiJIUzI1NiJ9'), false);
    assert.equal(clean.includes('custom-secret-val'), false);
    assert.match(clean, /\[REDACTED\]/);
  });

  it('enforces FIFO ring buffer size and level filtering', () => {
    const buf = new LogRingBuffer(3);
    buf.push({ timestamp: '2026-01-01T00:00:01Z', level: 'info', scope: 'a', message: 'm1' });
    buf.push({ timestamp: '2026-01-01T00:00:02Z', level: 'warn', scope: 'a', message: 'm2' });
    buf.push({ timestamp: '2026-01-01T00:00:03Z', level: 'error', scope: 'a', message: 'm3' });
    buf.push({ timestamp: '2026-01-01T00:00:04Z', level: 'info', scope: 'a', message: 'm4' });

    assert.equal(buf.size(), 3);
    assert.deepEqual(
      buf.getRecent(10).map((e) => e.message),
      ['m2', 'm3', 'm4'],
    );
    assert.deepEqual(
      buf.getRecent(10, 'error').map((e) => e.message),
      ['m3'],
    );
  });
});

describe('Phase 9A — Encrypted Session Backup & Restore', () => {
  it('roundtrips AES-256-GCM backup/restore, fails closed on short/wrong key, and rotates old files', async () => {
    const baseDir = await mkdtemp(join(tmpdir(), 'nova-backup-test-'));
    const authDir = join(baseDir, 'auth');
    const backupDir = join(baseDir, 'backups');
    const restoreDir = join(baseDir, 'restored');

    try {
      await mkdir(authDir, { recursive: true });
      await writeFile(join(authDir, 'creds.json'), JSON.stringify({ noiseKey: 'secret-test' }));
      await writeFile(join(authDir, 'sub.txt'), 'hello-session');

      // Fail-closed on empty or < 16 char passphrase
      await assert.rejects(
        () => createEncryptedSessionBackup({ authPath: authDir, backupDir, passphrase: 'short' }),
        /16 characters/i,
      );

      const validPass = 'super-strong-passphrase-12345';
      const b1 = await createEncryptedSessionBackup({
        authPath: authDir,
        backupDir,
        passphrase: validPass,
        maxKeep: 2,
      });
      await new Promise((r) => setTimeout(r, 15));
      const b2 = await createEncryptedSessionBackup({
        authPath: authDir,
        backupDir,
        passphrase: validPass,
        maxKeep: 2,
      });
      await new Promise((r) => setTimeout(r, 15));
      const b3 = await createEncryptedSessionBackup({
        authPath: authDir,
        backupDir,
        passphrase: validPass,
        maxKeep: 2,
      });

      const remaining = await readdir(backupDir);
      assert.equal(remaining.length, 2);
      assert.ok(remaining.includes(b2.fileName));
      assert.ok(remaining.includes(b3.fileName));
      assert.equal(remaining.includes(b1.fileName), false);

      // Wrong passphrase fails
      await assert.rejects(
        () =>
          restoreEncryptedSessionBackup({
            backupFile: b3.filePath,
            targetDir: restoreDir,
            passphrase: 'wrong-passphrase-99999999',
          }),
        /Decryption failed/,
      );

      // Valid passphrase restores cleanly
      const restored = await restoreEncryptedSessionBackup({
        backupFile: b3.filePath,
        targetDir: restoreDir,
        passphrase: validPass,
      });
      assert.equal(restored.restoredFiles.length, 2);
      assert.equal(await readFile(join(restoreDir, 'sub.txt'), 'utf8'), 'hello-session');
    } finally {
      await rm(baseDir, { recursive: true, force: true });
    }
  });
});

describe('Phase 9A — !privacy, Owner Auth, & System Commands', () => {
  it('enforces !privacy on/off/clear per user (anti-IDOR) and respects save_chat_history in !ai', async () => {
    const repos = createInMemoryRepositories();
    const replies: string[] = [];
    const observedHistoryLengths: number[] = [];

    const mockRouter: AIRouter = {
      isEnabled: () => true,
      listConfiguredProviders: () => ['groq'],
      getDefaultTarget: () => ({ provider: 'groq', model: 'llama' }),
      resolveTarget: () => ({ provider: 'groq', model: 'llama' }),
      async generate(req) {
        observedHistoryLengths.push(req.messages.length);
        return { text: 'AI response', provider: 'groq', model: 'llama' };
      },
      async listModels() {
        return [];
      },
    };

    const registry = new CommandRegistry();
    const manager = new PluginManager({ registry, logger: createNoopLogger() });
    manager.register(systemPlugin);
    manager.register(aiPlugin);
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
        async sendText(_c, t) {
          replies.push(t);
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
      ownerAuth: new OwnerAuthService({ ownerNumbers: ['628999'], ownerLids: [] }),
      registry,
      middlewares: [permissionMiddleware],
      pluginController: manager,
      userRepository: repos.users,
      userPreferenceRepository: repos.userPreferences,
      conversationRepository: repos.conversations,
      usageLogRepository: repos.usageLogs,
      aiRouter: mockRouter,
      logger: createNoopLogger(),
    });

    // User A disables chat history -> !ai runs statelessly
    await handler.handle(makeMessage('!privacy off', '628111'));
    await handler.handle(makeMessage('!ai first', '628111'));
    await handler.handle(makeMessage('!ai second', '628111'));
    assert.deepEqual(observedHistoryLengths, [1, 1]);

    // User B keeps history ON -> !ai saves conversation
    await handler.handle(makeMessage('!ai b1', '628222'));
    await handler.handle(makeMessage('!ai b2', '628222'));
    assert.equal(observedHistoryLengths[2], 1);
    assert.equal(observedHistoryLengths[3], 3);

    // User A runs !privacy clear -> User B's history remains intact!
    await handler.handle(makeMessage('!privacy clear', '628111'));
    const userB = await repos.users.findByIdentity('628222', null);
    assert.ok(userB);
    const convB = await repos.conversations.getOrCreateConversation({
      chatId: '628222@s.whatsapp.net',
      userId: userB.id,
      isGroup: false,
    });
    assert.equal((await repos.conversations.getRecentMessages(convB, 10)).length, 4);
  });

  it('rejects non-owners on admin commands, blocks group !backup session --send, and formats telemetry', async () => {
    const repos = createInMemoryRepositories();
    const replies: string[] = [];
    let docsSent = 0;

    globalLogBuffer.push({
      timestamp: '2026-12-28T00:00:00Z',
      level: 'info',
      scope: 'test',
      message: 'Sample log with sk-secret1234567890',
    });

    const registry = new CommandRegistry();
    const manager = new PluginManager({ registry, logger: createNoopLogger() });
    manager.register(systemPlugin);
    await manager.initializeAll();

    const gateway: MessagingGateway = {
      async start() {},
      async stop() {},
      async sendText(_c, t) {
        replies.push(t);
        return 'id';
      },
      async sendDocument() {
        docsSent += 1;
        return 'doc-1';
      },
      onMessage() {},
      getStatus: () => ({
        connection: 'open',
        connectedAt: new Date(),
        reconnectAttempts: 0,
        botJid: 'bot@s.whatsapp.net',
      }),
    };

    const handler = new MessageHandler({
      prefix: '!',
      botName: 'NOVA',
      startedAt: new Date(),
      allowSelfMessages: false,
      dedupCacheSize: 100,
      gateway,
      ownerAuth: new OwnerAuthService({ ownerNumbers: ['628999'], ownerLids: [] }),
      registry,
      middlewares: [permissionMiddleware],
      pluginController: manager,
      userRepository: repos.users,
      usageLogRepository: repos.usageLogs,
      scheduledTaskRepository: repos.scheduledTasks,
      uptimeMonitorRepository: repos.uptimeMonitors,
      databaseHealth: repos.health,
      logger: createNoopLogger(),
    });

    // Non-owner rejected on all admin commands
    const adminCmds = ['!runtime', '!logs', '!stats', '!health', '!queue', '!storage', '!backup'];
    for (const cmd of adminCmds) {
      await handler.handle(makeMessage(cmd, '628111'));
    }
    assert.equal(replies.length, adminCmds.length);
    for (const r of replies) {
      assert.match(r, /Access denied/i);
    }

    // Owner runs observability commands
    replies.length = 0;
    await handler.handle(makeMessage('!runtime', '628999'));
    await handler.handle(makeMessage('!logs 5', '628999'));
    await handler.handle(makeMessage('!stats 7d', '628999'));
    await handler.handle(makeMessage('!health', '628999'));
    await handler.handle(makeMessage('!queue', '628999'));
    await handler.handle(makeMessage('!storage', '628999'));

    assert.match(replies[0] ?? '', /Runtime Telemetry/);
    assert.match(replies[1] ?? '', /\[REDACTED\]/);
    assert.equal((replies[1] ?? '').includes('sk-secret1234567890'), false);
    assert.match(replies[2] ?? '', /Usage Stats/);
    assert.match(replies[3] ?? '', /System Health Check/);
    assert.match(replies[4] ?? '', /Queue & Job Monitor/);
    assert.match(replies[5] ?? '', /Storage Overview/);

    // Owner runs !backup session --send in a GROUP chat -> blocked from sending doc
    const baseDir = await mkdtemp(join(tmpdir(), 'nova-cmd-backup-'));
    const prevAuth = process.env.WA_AUTH_DB_PATH;
    const prevBackupDir = process.env.BACKUP_DIR;
    const prevKey = process.env.SESSION_BACKUP_KEY;
    try {
      const authFile = join(baseDir, 'auth.db');
      await writeFile(authFile, 'sqlite-dummy');
      process.env.WA_AUTH_DB_PATH = authFile;
      process.env.BACKUP_DIR = join(baseDir, 'backups');
      process.env.SESSION_BACKUP_KEY = 'valid-passphrase-12345678';

      await handler.handle(
        makeMessage('!backup session --send', '628999', {
          isGroup: true,
          chatId: '12345@g.us',
        }),
      );
      assert.equal(docsSent, 0);
      assert.match(replies[6] ?? '', /blocked for security/i);
    } finally {
      if (prevAuth === undefined) delete process.env.WA_AUTH_DB_PATH;
      else process.env.WA_AUTH_DB_PATH = prevAuth;
      if (prevBackupDir === undefined) delete process.env.BACKUP_DIR;
      else process.env.BACKUP_DIR = prevBackupDir;
      if (prevKey === undefined) delete process.env.SESSION_BACKUP_KEY;
      else process.env.SESSION_BACKUP_KEY = prevKey;
      await rm(baseDir, { recursive: true, force: true });
    }
  });
});
