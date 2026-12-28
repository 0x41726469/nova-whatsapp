import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { CommandRegistry } from '../src/core/command-registry.js';
import {
  evaluateWordleGuess,
  fetchFactWithFallback,
  fetchQuoteWithFallback,
  getDailyHoroscope,
  parseRpsMove,
  resolveRpsRound,
  TriviaSessionManager,
  WordleSessionManager,
} from '../src/core/entertainment.js';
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
import { makeWibDate } from '../src/core/wib-time.js';
import { permissionMiddleware } from '../src/middleware/builtin.js';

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

function makeMsg(
  userNum: string,
  text: string,
  chatId?: string,
): NormalizedMessage {
  return {
    id: `msg-${Math.random().toString(36).slice(2, 10)}`,
    chatId: chatId ?? `${userNum}@s.whatsapp.net`,
    senderId: `${userNum}@s.whatsapp.net`,
    senderPhoneNumber: userNum,
    senderLid: null,
    senderName: `User ${userNum}`,
    text,
    isGroup: Boolean(chatId?.endsWith('@g.us')),
    isFromMe: false,
    timestamp: Date.now(),
  };
}

describe('Phase 14A — Entertainment Core, Session Isolation & Fallbacks', () => {
  it('evaluates Wordle patterns accurately including duplicate letters', () => {
    assert.equal(evaluateWordleGuess('RUMAH', 'RUMAH'), '🟩🟩🟩🟩🟩');
    assert.equal(evaluateWordleGuess('HARUM', 'RUMAH'), '🟨🟨🟨🟨🟨');
    // Duplicate 'A' in guess when target 'RUMAH' has only one 'A'
    assert.equal(evaluateWordleGuess('AAAAA', 'RUMAH'), '⬛⬛⬛🟩⬛');
  });

  it('isolates Trivia and Wordle sessions per chatId and expires them after TTL', () => {
    let now = 1_000_000;
    const triviaMgr = new TriviaSessionManager(60_000, () => now);
    const wordleMgr = new WordleSessionManager(60_000, () => now);

    triviaMgr.start('groupA@g.us', 'u1');
    assert.ok(triviaMgr.getActive('groupA@g.us'));
    assert.equal(triviaMgr.getActive('groupB@g.us'), null);

    wordleMgr.start('groupA@g.us', 'u1', 'RUMAH');
    assert.ok(wordleMgr.getActive('groupA@g.us'));
    assert.equal(wordleMgr.getActive('groupB@g.us'), null);

    // Advance past TTL -> auto-expired
    now += 61_000;
    assert.equal(triviaMgr.getActive('groupA@g.us'), null);
    assert.equal(wordleMgr.getActive('groupA@g.us'), null);
  });

  it('resolves RPS, daily horoscope, and fails soft to local quotes/facts when API throws', async () => {
    assert.equal(parseRpsMove('batu'), 'rock');
    assert.equal(parseRpsMove('gunting'), 'scissors');
    assert.equal(parseRpsMove('kertas'), 'paper');
    assert.equal(resolveRpsRound('rock', 'scissors').outcome, 'win');
    assert.equal(resolveRpsRound('rock', 'paper').outcome, 'lose');
    assert.equal(resolveRpsRound('rock', 'rock').outcome, 'draw');

    const h = getDailyHoroscope('aries', makeWibDate(2026, 5, 11, 10, 0));
    assert.ok(h);
    assert.equal(h.label, 'Aries');

    const failingFetch: typeof fetch = async () => {
      throw new Error('network down');
    };
    const q = await fetchQuoteWithFallback(failingFetch);
    assert.equal(q.source, 'local');
    assert.ok(q.text.length > 0);

    const f = await fetchFactWithFallback(failingFetch);
    assert.equal(f.source, 'local');
    assert.ok(f.text.length > 0);
  });
});

describe('Phase 14A — Plugin Discovery, Anti-Exploit & MessageHandler Wiring', () => {
  it('loads entertainment plugin via PluginManager and enforces RPS bet bounds & commands', async () => {
    const repos = createInMemoryRepositories();
    const { gateway, sent } = createMockGateway();
    const ownerAuth = new OwnerAuthService({ ownerNumbers: ['628111'], ownerLids: [] });
    const registry = new CommandRegistry();
    const manager = new PluginManager({ registry, logger: createSilentLogger() });
    await manager.loadFromDirectory(resolve('src/plugins'));
    await manager.initializeAll();

    assert.ok(manager.listPlugins().find((p) => p.name === 'entertainment'));
    assert.ok(registry.resolve('quote'));
    assert.ok(registry.resolve('fact'));
    assert.ok(registry.resolve('horoscope'));
    assert.ok(registry.resolve('tod'));
    assert.ok(registry.resolve('rps'));
    assert.ok(registry.resolve('trivia'));
    assert.ok(registry.resolve('wordle'));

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
      walletRepository: repos.wallets,
    });

    await handler.handle(makeMsg('628222', '!horoscope leo'));
    assert.match(sent.at(-1)?.text ?? '', /Horoscope Leo/);

    await handler.handle(makeMsg('628222', '!tod truth'));
    assert.match(sent.at(-1)?.text ?? '', /TRUTH:/);

    await handler.handle(makeMsg('628222', '!rps batu'));
    assert.match(sent.at(-1)?.text ?? '', /Suit \/ RPS/);

    // Anti-exploit: negative/zero/over-max bets rejected
    await handler.handle(makeMsg('628222', '!rps batu -50'));
    assert.match(sent.at(-1)?.text ?? '', /bilangan bulat positif/i);

    await handler.handle(makeMsg('628222', '!rps batu 5000'));
    assert.match(sent.at(-1)?.text ?? '', /antara 10 sampai 1000/i);

    // Insufficient balance rejected cleanly
    await handler.handle(makeMsg('628222', '!rps batu 50'));
    assert.match(sent.at(-1)?.text ?? '', /Saldo token tidak cukup/i);

    // Trivia & Wordle in Group A do not leak to Group B
    await handler.handle(makeMsg('628222', '!trivia start', 'grpA@g.us'));
    assert.match(sent.at(-1)?.text ?? '', /Trivia \[/);

    await handler.handle(makeMsg('628333', '!trivia A', 'grpB@g.us'));
    assert.match(sent.at(-1)?.text ?? '', /Belum ada soal Trivia aktif/);

    await handler.handle(makeMsg('628222', '!wordle start', 'grpA@g.us'));
    assert.match(sent.at(-1)?.text ?? '', /Wordle Dimulai/);

    await handler.handle(makeMsg('628333', '!wordle status', 'grpB@g.us'));
    assert.match(sent.at(-1)?.text ?? '', /Belum ada sesi Wordle aktif/);
  });
});
