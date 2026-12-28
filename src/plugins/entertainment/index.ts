import { randomInt } from 'node:crypto';
import {
  DARE_DECK,
  evaluateWordleGuess,
  fetchFactWithFallback,
  fetchQuoteWithFallback,
  getDailyHoroscope,
  parseRpsMove,
  resolveRpsRound,
  TriviaSessionManager,
  TRUTH_DECK,
  WordleSessionManager,
  ZODIAC_SIGNS,
} from '../../core/entertainment.js';
import { getWibDateParts } from '../../core/wib-time.js';
import { BoundedCache } from '../../utils/bounded-cache.js';
import type { CommandContext, CommandHandler, Plugin } from '../../core/types.js';
import { MAX_GAME_BET, MIN_GAME_BET } from '../economy/index.js';

const triviaSessions = new TriviaSessionManager();
const wordleSessions = new WordleSessionManager();
const inFlightRpsUsers = new Set<string>();
const dailyTriviaRewardTokens = new BoundedCache<string, number>(500);
const dailyWordleRewardTokens = new BoundedCache<string, number>(500);
const TRIVIA_DAILY_TOKEN_CAP = 100;
const WORDLE_DAILY_TOKEN_CAP = 160;

async function ensureCallerUserId(ctx: CommandContext): Promise<string | null> {
  if (ctx.userId) return ctx.userId;
  if (!ctx.userRepository) return null;
  const user = await ctx.userRepository.upsertMinimalUser({
    phoneNumber: ctx.message.senderPhoneNumber,
    lid: ctx.message.senderLid,
    displayName: ctx.message.senderName,
    role: ctx.isOwner ? 'owner' : 'user',
  });
  return user?.id ?? null;
}

const quoteCommand: CommandHandler = {
  name: 'quote',
  aliases: ['quotes'],
  description: 'Get an inspirational quote',
  permission: 'public',
  cooldownMs: 2000,
  async execute(ctx) {
    const q = await fetchQuoteWithFallback();
    await ctx.reply(`"${q.text}"\n— *${q.author}*`);
  },
};

const factCommand: CommandHandler = {
  name: 'fact',
  aliases: ['facts'],
  description: 'Get an interesting random fact',
  permission: 'public',
  cooldownMs: 2000,
  async execute(ctx) {
    const f = await fetchFactWithFallback();
    await ctx.reply(`*Fakta Menarik:*\n${f.text}`);
  },
};

const horoscopeCommand: CommandHandler = {
  name: 'horoscope',
  aliases: ['zodiac', 'zodiak'],
  description: 'Check daily horoscope (!horoscope <sign>)',
  permission: 'public',
  cooldownMs: 2000,
  async execute(ctx) {
    const signArg = ctx.command.args[0]?.trim();
    if (!signArg) {
      const list = ZODIAC_SIGNS.map((z) => z.key).join(', ');
      await ctx.reply(`Gunakan: ${ctx.command.prefix}horoscope <zodiak>\nPilihan: ${list}`);
      return;
    }
    const reading = getDailyHoroscope(signArg);
    if (!reading) {
      await ctx.reply(`Zodiak "${signArg}" tidak dikenali. Contoh: aries, taurus, gemini, leo, virgo.`);
      return;
    }
    await ctx.reply(
      [
        `*Horoscope ${reading.label}* (${reading.dates})`,
        `- Tanggal (WIB): ${reading.dateStr}`,
        `- Ramalan: ${reading.message}`,
        `- Angka Keberuntungan: *${reading.luckyNumber}*`,
      ].join('\n'),
    );
  },
};

const todCommand: CommandHandler = {
  name: 'tod',
  aliases: ['truth', 'dare'],
  description: 'Play Truth or Dare (!tod [truth|dare])',
  permission: 'public',
  cooldownMs: 2000,
  async execute(ctx) {
    const invoked = ctx.command.name.toLowerCase();
    const arg = ctx.command.args[0]?.toLowerCase();
    const mode =
      invoked === 'truth' || arg === 'truth'
        ? 'truth'
        : invoked === 'dare' || arg === 'dare'
          ? 'dare'
          : randomInt(0, 2) === 0
            ? 'truth'
            : 'dare';

    if (mode === 'truth') {
      const prompt = TRUTH_DECK[randomInt(0, TRUTH_DECK.length)]!;
      await ctx.reply(`*TRUTH:*\n${prompt}`);
      return;
    }
    const prompt = DARE_DECK[randomInt(0, DARE_DECK.length)]!;
    await ctx.reply(`*DARE:*\n${prompt}`);
  },
};

const rpsCommand: CommandHandler = {
  name: 'rps',
  aliases: ['suit'],
  description: 'Play Rock-Paper-Scissors (!rps <batu|gunting|kertas> [bet])',
  permission: 'public',
  cooldownMs: 2500,
  async execute(ctx) {
    const moveRaw = ctx.command.args[0];
    if (!moveRaw) {
      await ctx.reply(`Gunakan: ${ctx.command.prefix}rps <batu|gunting|kertas> [taruhan ${MIN_GAME_BET}-${MAX_GAME_BET}]`);
      return;
    }
    const move = parseRpsMove(moveRaw);
    if (!move) {
      await ctx.reply('Pilihan tidak valid. Gunakan: `batu`/`rock`, `gunting`/`scissors`, atau `kertas`/`paper`.');
      return;
    }

    const betRaw = ctx.command.args[1];
    let bet = 0;
    if (betRaw !== undefined) {
      if (!/^\d+$/.test(betRaw.trim())) {
        await ctx.reply('Taruhan harus berupa bilangan bulat positif.');
        return;
      }
      bet = Number(betRaw.trim());
      if (!Number.isSafeInteger(bet) || bet < MIN_GAME_BET || bet > MAX_GAME_BET) {
        await ctx.reply(`Taruhan harus antara ${MIN_GAME_BET} sampai ${MAX_GAME_BET} token.`);
        return;
      }
    }

    if (bet > 0) {
      if (!ctx.walletRepository) {
        await ctx.reply('Wallet service sedang tidak tersedia untuk taruhan.');
        return;
      }
      if (inFlightRpsUsers.has(ctx.message.senderId)) {
        await ctx.reply('Tunggu giliran RPS sebelumnya selesai.');
        return;
      }
      inFlightRpsUsers.add(ctx.message.senderId);
      try {
        const userId = await ensureCallerUserId(ctx);
        if (!userId) {
          await ctx.reply('Identitas user tidak dapat diselesaikan.');
          return;
        }
        let debit: { balance: number; transactionId: string };
        try {
          debit = await ctx.walletRepository.transact({
            userId,
            txType: 'debit',
            amount: -bet,
            reason: 'RPS bet',
            metadata: { game: 'rps', bet },
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (/insufficient|balance/i.test(msg)) {
            const w = await ctx.walletRepository.getWallet(userId, 0);
            await ctx.reply(`Saldo token tidak cukup (saldo Anda: ${w.balance} token).`);
            return;
          }
          throw err;
        }

        const res = resolveRpsRound(move);
        let finalBalance = debit.balance;
        if (res.outcome === 'win') {
          const payout = bet * 2;
          const credit = await ctx.walletRepository.transact({
            userId,
            txType: 'reward',
            amount: payout,
            reason: 'RPS win',
            metadata: { game: 'rps', bet, payout },
          });
          finalBalance = credit.balance;
        } else if (res.outcome === 'draw') {
          const refund = await ctx.walletRepository.transact({
            userId,
            txType: 'refund',
            amount: bet,
            reason: 'RPS draw refund',
            metadata: { game: 'rps', bet },
          });
          finalBalance = refund.balance;
        }

        const statusText =
          res.outcome === 'win'
            ? `MENANG! (+${bet} net)`
            : res.outcome === 'draw'
              ? 'SERI (taruhan dikembalikan)'
              : `KALAH (-${bet} token)`;

        await ctx.reply(
          `*Suit / RPS*\n- Kamu: ${res.playerLabel}\n- NOVA: ${res.botLabel}\n- Hasil: *${statusText}*\n- Saldo: *${finalBalance}* token`,
        );
      } finally {
        inFlightRpsUsers.delete(ctx.message.senderId);
      }
      return;
    }

    const res = resolveRpsRound(move);
    const statusText =
      res.outcome === 'win' ? 'Kamu MENANG!' : res.outcome === 'draw' ? 'SERI!' : 'NOVA Menang!';
    await ctx.reply(`*Suit / RPS*\n- Kamu: ${res.playerLabel}\n- NOVA: ${res.botLabel}\n- Hasil: *${statusText}*`);
  },
};

const triviaCommand: CommandHandler = {
  name: 'trivia',
  description: 'Play chat-scoped Trivia quiz (!trivia [start|A|B|C|D|skip])',
  permission: 'public',
  cooldownMs: 2000,
  async execute(ctx) {
    const arg = ctx.command.args[0]?.trim().toLowerCase();
    const active = triviaSessions.getActive(ctx.message.chatId);

    if (!arg || arg === 'start') {
      if (active && arg !== 'start') {
        const opts = active.question.options
          .map((o, i) => `${String.fromCharCode(65 + i)}. ${o}`)
          .join('\n');
        await ctx.reply(
          `*Trivia Aktif [${active.question.category}]*\n${active.question.question}\n\n${opts}\n\nJawab dengan: \`${ctx.command.prefix}trivia <A|B|C|D>\``,
        );
        return;
      }
      const session = triviaSessions.start(ctx.message.chatId, ctx.message.senderId);
      const opts = session.question.options
        .map((o, i) => `${String.fromCharCode(65 + i)}. ${o}`)
        .join('\n');
      await ctx.reply(
        `*Trivia [${session.question.category}]*\n${session.question.question}\n\n${opts}\n\nJawab dalam 3 menit dengan \`${ctx.command.prefix}trivia <A|B|C|D>\``,
      );
      return;
    }

    if (arg === 'skip') {
      if (!active) {
        await ctx.reply('Tidak ada sesi Trivia aktif di chat ini.');
        return;
      }
      const correctLetter = String.fromCharCode(65 + active.question.answerIndex);
      const correctText = active.question.options[active.question.answerIndex]!;
      triviaSessions.clear(ctx.message.chatId);
      await ctx.reply(`Trivia dilewati. Jawaban benar: *${correctLetter}. ${correctText}*`);
      return;
    }

    const idxMap: Record<string, number> = { a: 0, b: 1, c: 2, d: 3, '1': 0, '2': 1, '3': 2, '4': 3 };
    const chosen = idxMap[arg];
    if (chosen === undefined) {
      await ctx.reply(`Gunakan \`${ctx.command.prefix}trivia start\`, \`${ctx.command.prefix}trivia <A|B|C|D>\`, atau \`${ctx.command.prefix}trivia skip\`.`);
      return;
    }

    if (!active) {
      await ctx.reply(`Belum ada soal Trivia aktif. Mulai dengan \`${ctx.command.prefix}trivia start\`.`);
      return;
    }

    if (chosen === active.question.answerIndex) {
      triviaSessions.clear(ctx.message.chatId);
      let rewardNote = '';
      if (ctx.walletRepository) {
        const userId = await ensureCallerUserId(ctx);
        if (userId) {
          const dayKey = `${userId}:${getWibDateParts().dateStr}`;
          const earnedToday = dailyTriviaRewardTokens.get(dayKey) ?? 0;
          if (earnedToday >= TRIVIA_DAILY_TOKEN_CAP) {
            rewardNote = `\n_(Batas reward Trivia harian ${TRIVIA_DAILY_TOKEN_CAP} token tercapai)_`;
          } else {
            const res = await ctx.walletRepository.transact({
              userId,
              txType: 'reward',
              amount: 25,
              reason: 'Trivia reward',
              metadata: { game: 'trivia' },
            });
            dailyTriviaRewardTokens.set(dayKey, earnedToday + 25);
            rewardNote = `\n+25 token! Saldo: *${res.balance}* token.`;
          }
        }
      }
      await ctx.reply(`*BENAR!* Jawaban: ${active.question.options[active.question.answerIndex]}${rewardNote}`);
      return;
    }

    await ctx.reply(`Kurang tepat! Coba lagi atau ketik \`${ctx.command.prefix}trivia skip\`.`);
  },
};

const wordleCommand: CommandHandler = {
  name: 'wordle',
  description: 'Play 5-letter Wordle (!wordle [start|<5-letter-word>|status|giveup])',
  permission: 'public',
  cooldownMs: 2000,
  async execute(ctx) {
    const arg = ctx.command.args[0]?.trim().toUpperCase();
    let session = wordleSessions.getActive(ctx.message.chatId);

    if (!arg || arg === 'START') {
      if (session && arg !== 'START') {
        const board = session.guesses.map((g) => `${g.pattern} \`${g.word}\``).join('\n') || '(Belum ada tebakan)';
        await ctx.reply(`*Wordle Aktif* (${session.guesses.length}/${session.maxAttempts})\n${board}`);
        return;
      }
      session = wordleSessions.start(ctx.message.chatId, ctx.message.senderId);
      await ctx.reply(
        `*Wordle Dimulai!*\nTebak kata 5 huruf (6 percobaan).\nKetik: \`${ctx.command.prefix}wordle <KATA5HURUF>\``,
      );
      return;
    }

    if (arg === 'STATUS') {
      if (!session) {
        await ctx.reply(`Belum ada sesi Wordle aktif. Mulai dengan \`${ctx.command.prefix}wordle start\`.`);
        return;
      }
      const board = session.guesses.map((g) => `${g.pattern} \`${g.word}\``).join('\n') || '(Belum ada tebakan)';
      await ctx.reply(`*Wordle Status* (${session.guesses.length}/${session.maxAttempts})\n${board}`);
      return;
    }

    if (arg === 'GIVEUP') {
      if (!session) {
        await ctx.reply('Tidak ada sesi Wordle aktif.');
        return;
      }
      const answer = session.targetWord;
      wordleSessions.clear(ctx.message.chatId);
      await ctx.reply(`Wordle diakhiri. Kata yang benar adalah *${answer}*.`);
      return;
    }

    if (!/^[A-Z]{5}$/.test(arg)) {
      await ctx.reply('Tebakan Wordle harus tepat 5 huruf A-Z (contoh: `!wordle RUMAH`).');
      return;
    }

    if (!session) {
      session = wordleSessions.start(ctx.message.chatId, ctx.message.senderId);
    }

    const pattern = evaluateWordleGuess(arg, session.targetWord);
    session.guesses.push({ word: arg, pattern });
    const board = session.guesses.map((g) => `${g.pattern} \`${g.word}\``).join('\n');

    if (arg === session.targetWord) {
      wordleSessions.clear(ctx.message.chatId);
      let rewardNote = '';
      if (ctx.walletRepository) {
        const userId = await ensureCallerUserId(ctx);
        if (userId) {
          const dayKey = `${userId}:${getWibDateParts().dateStr}`;
          const earnedToday = dailyWordleRewardTokens.get(dayKey) ?? 0;
          if (earnedToday >= WORDLE_DAILY_TOKEN_CAP) {
            rewardNote = `\n_(Batas reward Wordle harian ${WORDLE_DAILY_TOKEN_CAP} token tercapai)_`;
          } else {
            const res = await ctx.walletRepository.transact({
              userId,
              txType: 'reward',
              amount: 40,
              reason: 'Wordle win reward',
              metadata: { game: 'wordle', attempts: session.guesses.length },
            });
            dailyWordleRewardTokens.set(dayKey, earnedToday + 40);
            rewardNote = `\n+40 token! Saldo: *${res.balance}* token.`;
          }
        }
      }
      await ctx.reply(`*MENANG!* (${session.guesses.length}/${session.maxAttempts})\n${board}${rewardNote}`);
      return;
    }

    if (session.guesses.length >= session.maxAttempts) {
      const answer = session.targetWord;
      wordleSessions.clear(ctx.message.chatId);
      await ctx.reply(`*Kesempatan Habis!* Kata yang benar: *${answer}*\n${board}`);
      return;
    }

    await ctx.reply(`*Wordle* (${session.guesses.length}/${session.maxAttempts})\n${board}`);
  },
};

export const entertainmentPlugin: Plugin = {
  name: 'entertainment',
  version: '1.0.0',
  description: 'Quotes, facts, horoscope, Truth or Dare, RPS, Trivia, and Wordle mini-games',
  defaultEnabled: true,
  defaultConfig: {},
  commands: [
    quoteCommand,
    factCommand,
    horoscopeCommand,
    todCommand,
    rpsCommand,
    triviaCommand,
    wordleCommand,
  ],
};

export default entertainmentPlugin;
