import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { CommandRegistry } from '../src/core/command-registry.js';
import { createInMemoryRepositories } from '../src/core/memory-repositories.js';
import { MessageHandler } from '../src/core/message-handler.js';
import { MusicLookupService } from '../src/core/music-lookup.js';
import { OwnerAuthService } from '../src/core/owner-auth.js';
import { PluginManager } from '../src/core/plugin-manager.js';
import { calculateLevelFromXp, ProgressionService } from '../src/core/progression-rpg.js';
import { checkTttWinner, TicTacToeManager } from '../src/core/tictactoe.js';
import type { MessagingGateway, NormalizedMessage } from '../src/core/types.js';
import { createLogger } from '../src/utils/logger.js';

function createMockGateway(sent: Array<{ chatId: string; text: string }>): MessagingGateway {
  return {
    start: async () => {},
    stop: async () => {},
    sendText: async (chatId, text) => {
      sent.push({ chatId, text });
      return `msg-${sent.length}`;
    },
    getStatus: () => ({
      connection: 'open',
      connectedAt: new Date(),
      reconnectAttempts: 0,
      botJid: '628000000000@s.whatsapp.net',
    }),
  };
}

function makeMessage(overrides: Partial<NormalizedMessage> = {}): NormalizedMessage {
  return {
    id: `m-${Math.random().toString(36).slice(2, 10)}`,
    chatId: '628111111111@s.whatsapp.net',
    senderId: '628111111111@s.whatsapp.net',
    senderPhoneNumber: '628111111111',
    senderLid: null,
    senderName: 'Tester',
    text: '',
    isGroup: false,
    isFromMe: false,
    timestamp: Date.now(),
    ...overrides,
  };
}

describe('Phase 14B — Progression, RPG, Tic-Tac-Toe & Music/Lyrics', () => {
  it('loads progression-rpg plugin from disk via PluginManager', async () => {
    const logger = createLogger('silent');
    const registry = new CommandRegistry();
    const manager = new PluginManager({ registry, logger });

    await manager.loadFromDirectory(resolve('src/plugins'));
    await manager.initializeAll();
    await manager.initializeAll();
    assert.ok(manager.listPlugins().some((p) => p.name === 'progression-rpg'));
    assert.ok(registry.resolve('ttt'));
    assert.ok(registry.resolve('music'));
    assert.ok(registry.resolve('lyrics'));
    assert.ok(registry.resolve('xp'));
    assert.ok(registry.resolve('inventory'));
    assert.ok(registry.resolve('achievements'));
    assert.ok(registry.resolve('rpg'));
  });

  it('TicTacToeManager enforces turns, PvP accept/resign, and bot moves', () => {
    assert.equal(checkTttWinner(['X', 'X', 'X', null, null, null, null, null, null]), 'X');
    assert.equal(checkTttWinner(['X', 'O', 'X', 'X', 'O', 'O', 'O', 'X', 'X']), 'draw');

    const ttt = new TicTacToeManager({ ttlMs: 60_000 });
    const chatA = 'chat-a@g.us';
    const chatB = 'chat-b@g.us';

    const startBot = ttt.startBotGame(chatA, 'u1', 'User1');
    assert.equal(startBot.ok, true);
    const move1 = ttt.makeMove(chatA, 'u1', 5);
    assert.equal(move1.ok, true);
    if (move1.ok) {
      assert.equal(move1.session.board[4], 'X');
      assert.ok(move1.botMoveCell && move1.botMoveCell >= 1 && move1.botMoveCell <= 9);
    }

    // Chat-scoped isolation: chatB is independent from chatA
    const challenge = ttt.challengePlayer(chatB, 'u1', 'User1', 'u2', 'User2');
    assert.equal(challenge.ok, true);
    assert.equal(ttt.acceptChallenge(chatB, 'u3').ok, false);
    assert.equal(ttt.acceptChallenge(chatB, 'u2').ok, true);
    assert.equal(ttt.makeMove(chatB, 'u2', 1).ok, false); // X goes first
    assert.equal(ttt.makeMove(chatB, 'u1', 1).ok, true);
    assert.equal(ttt.makeMove(chatB, 'u2', 1).ok, false); // cell already occupied
    const resign = ttt.resign(chatB, 'u1');
    assert.equal(resign.ok, true);
    if (resign.ok) {
      assert.equal(resign.winnerMark, 'O');
    }
  });

  it('MusicLookupService parses iTunes text/javascript and falls back to Deezer / lyrics.ovh', async () => {
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('itunes.apple.com')) {
        return new Response(
          JSON.stringify({
            results: [
              {
                trackName: 'Yellow',
                artistName: 'Coldplay',
                collectionName: 'Parachutes',
                trackTimeMillis: 266000,
                releaseDate: '2000-07-10T07:00:00Z',
                primaryGenreName: 'Alternative',
                trackViewUrl: 'https://music.apple.com/track/yellow',
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'text/javascript; charset=utf-8' } },
        );
      }
      if (url.includes('lrclib.net')) {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      if (url.includes('api.lyrics.ovh')) {
        return new Response(
          JSON.stringify({ lyrics: 'Look at the stars\nLook how they shine for you' }),
          { status: 200 },
        );
      }
      return new Response('not found', { status: 404 });
    };

    const service = new MusicLookupService({ fetchImpl: mockFetch });
    const tracks = await service.searchMusic('Coldplay Yellow');
    assert.equal(tracks.length, 1);
    assert.equal(tracks[0]?.source, 'itunes');
    assert.equal(tracks[0]?.title, 'Yellow');

    const lyrics = await service.searchLyrics('Coldplay - Yellow');
    assert.ok(lyrics);
    assert.equal(lyrics.source, 'lyrics.ovh');
    assert.match(lyrics.lyrics, /Look at the stars/);
  });

  it('ProgressionService enforces XP cooldown, anti-IDOR, RPG lifecycle, and single-flight buy lock', async () => {
    const repos = createInMemoryRepositories();
    const u1 = await repos.users.upsertMinimalUser({ phoneNumber: '628111', lid: null, displayName: 'U1', role: 'user' });
    const u2 = await repos.users.upsertMinimalUser({ phoneNumber: '628222', lid: null, displayName: 'U2', role: 'user' });
    assert.ok(u1 && u2);

    const svc = new ProgressionService(
      repos.progression,
      repos.inventory,
      repos.achievements,
      repos.rpg,
      repos.wallets,
    );

    assert.equal(calculateLevelFromXp(0), 1);
    assert.equal(calculateLevelFromXp(100), 2);
    assert.equal(calculateLevelFromXp(400), 3);

    const t0 = 1_700_000_000_000;
    const first = await svc.awardPassiveCommandXp(u1.id, t0);
    assert.equal(first.awarded, true);
    assert.ok(first.record.xp >= 10);

    // Within 45s cooldown -> command count increments, XP does not double-award
    const second = await svc.awardPassiveCommandXp(u1.id, t0 + 10_000);
    assert.equal(second.awarded, false);
    assert.equal(second.record.xp, first.record.xp);
    assert.equal(second.record.totalCommands, 2);

    // Start RPG hero for u1, u2 stays isolated
    const startRes = await svc.startRpgHero(u1.id, 'warrior');
    assert.equal(startRes.ok, true);
    assert.equal(await repos.rpg.getByUser(u2.id), null);

    // u1 has 15 (first_command) + 25 (rpg_starter) = 40 tokens.
    // Firing two parallel 30-token buys (potion) must allow exactly 1 and reject the 2nd.
    const [b1, b2] = await Promise.all([
      svc.buyItem(u1.id, 'potion', 1), // 30 tokens
      svc.buyItem(u1.id, 'potion', 1), // 30 tokens -> should fail because only 10 left
    ]);
    assert.equal([b1.ok, b2.ok].filter(Boolean).length, 1);

    const huntRes = await svc.huntMonster(u1.id, t0 + 60_000);
    assert.equal(huntRes.ok, true);
    if (huntRes.ok) {
      assert.equal(huntRes.profile.stamina, 85);
    }
  });

  it('wires Phase 14B repositories & passive XP through real MessageHandler constructor', async () => {
    const logger = createLogger('silent');
    const registry = new CommandRegistry();
    const manager = new PluginManager({ registry, logger });
    await manager.loadFromDirectory(resolve('src/plugins'));
    await manager.initializeAll();

    const repos = createInMemoryRepositories();
    const sent: Array<{ chatId: string; text: string }> = [];
    const gateway = createMockGateway(sent);
    const ownerAuth = new OwnerAuthService({ ownerNumbers: [], ownerLids: [] });

    const handler = new MessageHandler({
      prefix: '!',
      botName: 'NOVA',
      startedAt: new Date(),
      allowSelfMessages: false,
      dedupCacheSize: 100,
      gateway,
      ownerAuth,
      registry,
      pluginController: manager,
      userRepository: repos.users,
      walletRepository: repos.wallets,
      progressionRepository: repos.progression,
      inventoryRepository: repos.inventory,
      achievementRepository: repos.achievements,
      rpgRepository: repos.rpg,
      logger,
    });

    await handler.handle(makeMessage({ text: '!rpg start mage' }));
    await handler.handle(makeMessage({ text: '!xp' }));
    await handler.handle(makeMessage({ text: '!inv' }));
    await handler.handle(makeMessage({ text: '!achievements' }));

    assert.equal(sent.length, 4);
    assert.match(sent[0]!.text, /Hero Tercipta/);
    assert.match(sent[1]!.text, /Level & XP/);
    assert.match(sent[2]!.text, /Health Potion/);
    assert.match(sent[3]!.text, /Achievements/);
  });
});
