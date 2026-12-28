import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { CommandRegistry } from '../src/core/command-registry.js';
import { createInMemoryRepositories } from '../src/core/memory-repositories.js';
import { MessageHandler } from '../src/core/message-handler.js';
import { OwnerAuthService } from '../src/core/owner-auth.js';
import { PluginManager } from '../src/core/plugin-manager.js';
import type {
  CommandLogger,
  GatewayStatus,
  MessagingGateway,
  NormalizedMessage,
} from '../src/core/types.js';
import {
  computeHabitStreaks,
  escapeCsvCell,
  generatePassphrase,
  generatePassword,
  parseIdrAmount,
  personalVaultPlugin,
} from '../src/plugins/personal-vault/index.js';
import {
  deleteUserVaultFile,
  readUserVaultFile,
  resolveSafeUserFilePath,
  sanitizeDisplayName,
  writeUserVaultFile,
} from '../src/utils/user-file-vault.js';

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
  docs: Array<{ chatId: string; fileName: string; buffer: Buffer }>;
} {
  const sent: Array<{ chatId: string; text: string }> = [];
  const docs: Array<{ chatId: string; fileName: string; buffer: Buffer }> = [];
  const gateway: MessagingGateway = {
    start: async () => {},
    stop: async () => {},
    sendText: async (chatId, text) => {
      sent.push({ chatId, text });
      return `msg-${sent.length}`;
    },
    sendDocument: async (chatId, buffer, options) => {
      docs.push({ chatId, fileName: options.fileName, buffer });
      return `doc-${docs.length}`;
    },
    onMessage: () => {},
    getStatus: (): GatewayStatus => ({
      connection: 'open',
      connectedAt: new Date(),
      reconnectAttempts: 0,
      botJid: '628000000000@s.whatsapp.net',
    }),
  };
  return { gateway, sent, docs };
}

function makeMsg(userNum: string, text: string, isGroup = false): NormalizedMessage {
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

describe('Phase 11B — IDR Parser, CSV Injection, & Habit Streaks', () => {
  it('parses Indonesian IDR formats and rejects <= 0, non-numeric, and overflow', () => {
    assert.equal(parseIdrAmount('50k'), 50_000);
    assert.equal(parseIdrAmount('50rb'), 50_000);
    assert.equal(parseIdrAmount('1.5jt'), 1_500_000);
    assert.equal(parseIdrAmount('25.000'), 25_000);
    assert.equal(parseIdrAmount('25000'), 25_000);
    assert.equal(parseIdrAmount('Rp 120.000'), 120_000);

    assert.throws(() => parseIdrAmount('0'));
    assert.throws(() => parseIdrAmount('-5000'));
    assert.throws(() => parseIdrAmount('abc'));
    assert.throws(() => parseIdrAmount('99999999999999'));
  });

  it('neutralizes CSV formula injection payloads', () => {
    assert.equal(escapeCsvCell('=SUM(A1:A2)'), "'=SUM(A1:A2)");
    assert.equal(escapeCsvCell('+cmd'), "'+cmd");
    assert.equal(escapeCsvCell('-1+1'), "'-1+1");
    assert.equal(escapeCsvCell('@evil'), "'@evil");
    assert.equal(escapeCsvCell('\tval'), "'\tval");
    assert.equal(escapeCsvCell('Makan siang'), 'Makan siang');
  });

  it('computes habit streaks accurately in WIB and enforces unique daily logs', async () => {
    const streak = computeHabitStreaks(
      ['2026-12-25', '2026-12-26', '2026-12-27', '2026-12-28'],
      '2026-12-28',
    );
    assert.equal(streak.currentStreak, 4);
    assert.equal(streak.longestStreak, 4);
    assert.equal(streak.weekCount, 4);
    assert.equal(streak.doneToday, true);

    const repos = createInMemoryRepositories();
    const h = await repos.habits.createHabit({
      shortId: 'hab1',
      userId: 'u1',
      name: 'Olahraga',
      targetPerWeek: 5,
    });
    const first = await repos.habits.logDone('u1', h.shortId, '2026-12-28');
    const second = await repos.habits.logDone('u1', h.shortId, '2026-12-28');
    assert.equal(first?.alreadyLogged, false);
    assert.equal(second?.alreadyLogged, true);
  });
});

describe('Phase 11B — Budget Alerts, Anti-IDOR, DM Privacy, & CSPRNG Passwords', () => {
  it('triggers 80%/100% budget alerts, blocks sensitive commands in group, and isolates users', async () => {
    const repos = createInMemoryRepositories();
    const mock = createMockGateway();
    const registry = new CommandRegistry();
    for (const cmd of personalVaultPlugin.commands) {
      registry.register(cmd, personalVaultPlugin.name);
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
      habitRepository: repos.habits,
      expenseRepository: repos.expenses,
      journalRepository: repos.journals,
      clipboardRepository: repos.clipboards,
      fileVaultRepository: repos.fileVault,
      logger: createSilentLogger(),
    });

    // Set budget 100k for makan -> spend 80k (80% warning) -> spend 25k (105% warning)
    await handler.handle(makeMsg('628111', '!budget set 100k makan'));
    await handler.handle(makeMsg('628111', '!expense 80k makan Nasi Padang'));
    assert.match(mock.sent[mock.sent.length - 1]!.text, /80%/);

    await handler.handle(makeMsg('628111', '!expense 25k makan Kopi'));
    assert.match(mock.sent[mock.sent.length - 1]!.text, /105%/);

    // Export CSV neutralizes formula
    await handler.handle(makeMsg('628111', '!expense 5k makan =evil'));
    await handler.handle(makeMsg('628111', '!expense export'));
    assert.ok(mock.docs.length >= 1);
    assert.match(mock.docs[0]!.buffer.toString('utf8'), /'=evil/);

    // User 2 cannot delete User 1's journal/clip
    await handler.handle(makeMsg('628111', '!journal add Hari yang baik --mood happy #life'));
    await handler.handle(makeMsg('628111', '!clip save api_note | hello world'));
    const u1 = await repos.users.upsertMinimalUser({
      phoneNumber: '628111',
      lid: null,
      displayName: null,
      role: 'user',
    });
    const j1 = await repos.journals.listByUser(u1.id);
    const c1 = await repos.clipboards.listByUser(u1.id);

    await handler.handle(makeMsg('628222', `!journal del ${j1[0]!.shortId}`));
    assert.match(mock.sent[mock.sent.length - 1]!.text, /tidak ditemukan/);

    await handler.handle(makeMsg('628222', `!clip get ${c1[0]!.shortId}`));
    assert.match(mock.sent[mock.sent.length - 1]!.text, /tidak ditemukan/);

    // Group blocks !passgen, !passphrase, !expense, !journal, !clip, !file
    for (const cmd of ['!passgen', '!passphrase', '!expense list', '!journal list', '!clip list', '!file list']) {
      await handler.handle(makeMsg('628111', cmd, true));
      assert.match(mock.sent[mock.sent.length - 1]!.text, /DM/i);
    }

    // CSPRNG password & passphrase generation
    const pwd = generatePassword({ length: 20, mode: 'default' });
    assert.equal(pwd.length, 20);
    const pin = generatePassword({ length: 8, mode: 'pin' });
    assert.match(pin, /^\d{8}$/);
    const phrase = generatePassphrase(5, '-');
    assert.equal(phrase.split('-').length, 5);
  });
});

describe('Phase 11B — Sandboxed File Vault & Plugin Discovery', () => {
  it('blocks path traversal, sanitizes filenames, writes UUID files, and deletes cleanly', async () => {
    const tmpBase = mkdtempSync(join(os.tmpdir(), 'nova-vault-test-'));
    try {
      assert.throws(() => resolveSafeUserFilePath(tmpBase, '../evil', 'file.bin'));
      assert.throws(() => resolveSafeUserFilePath(tmpBase, 'user1', '../../etc/passwd'));
      assert.throws(() => resolveSafeUserFilePath(tmpBase, 'user1', 'bad\0.bin'));

      assert.equal(sanitizeDisplayName('../../etc/passwd'), 'passwd');
      assert.equal(sanitizeDisplayName('report\r\nfinal?.pdf'), 'report__final_.pdf');

      const { storageName, filePath } = await writeUserVaultFile(
        tmpBase,
        'user-123',
        Buffer.from('hello vault'),
      );
      assert.equal(existsSync(filePath), true);
      const readBack = await readUserVaultFile(tmpBase, 'user-123', storageName);
      assert.equal(readBack.toString('utf8'), 'hello vault');

      await deleteUserVaultFile(tmpBase, 'user-123', storageName);
      assert.equal(existsSync(filePath), false);
    } finally {
      rmSync(tmpBase, { recursive: true, force: true });
    }
  });

  it('discovers personal-vault plugin via PluginManager.loadFromDirectory without conflicts', async () => {
    const registry = new CommandRegistry();
    const pluginManager = new PluginManager({
      registry,
      logger: createSilentLogger(),
    });

    await pluginManager.loadFromDirectory(resolve('src/plugins'));
    await pluginManager.initializeAll();

    const info = pluginManager.listPlugins().find((p) => p.name === 'personal-vault');
    assert.ok(info, 'personal-vault plugin must be discovered');
    assert.equal(info.state, 'enabled');
    for (const cmd of ['habit', 'expense', 'income', 'budget', 'journal', 'clip', 'passgen', 'passphrase', 'file']) {
      assert.ok(registry.resolve(cmd), `Command ${cmd} must be registered`);
    }

    await pluginManager.shutdownAll();
  });
});
