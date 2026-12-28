import { formatDuration, MusicLookupService } from '../../core/music-lookup.js';
import {
  ACHIEVEMENT_CATALOG,
  calculateLevelFromXp,
  ITEM_CATALOG,
  ProgressionService,
  RPG_CLASS_BASE_STATS,
  xpRequiredForLevel,
} from '../../core/progression-rpg.js';
import type { RpgHeroClass } from '../../core/repositories.js';
import { renderTttBoard, TicTacToeManager } from '../../core/tictactoe.js';
import type { CommandContext, CommandHandler, Plugin } from '../../core/types.js';
import { redactSecrets } from '../../utils/log-buffer.js';

const tttManager = new TicTacToeManager();
const musicService = new MusicLookupService();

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

function getProgressionService(ctx: CommandContext): ProgressionService | null {
  if (ctx.progressionService) return ctx.progressionService;
  if (
    ctx.progressionRepository &&
    ctx.inventoryRepository &&
    ctx.achievementRepository &&
    ctx.rpgRepository
  ) {
    return new ProgressionService(
      ctx.progressionRepository,
      ctx.inventoryRepository,
      ctx.achievementRepository,
      ctx.rpgRepository,
      ctx.walletRepository,
    );
  }
  return null;
}

function formatSenderLabel(ctx: CommandContext): string {
  return ctx.message.senderName?.trim() || ctx.message.senderId.split('@')[0] || 'Player';
}

const tttCommand: CommandHandler = {
  name: 'ttt',
  aliases: ['tictactoe'],
  description: 'Play Tic-Tac-Toe vs Bot or PvP (!ttt [1-9|challenge @user|accept|resign])',
  permission: 'public',
  cooldownMs: 1500,
  async execute(ctx) {
    const p = ctx.command.prefix;
    const rawArg = ctx.command.args[0]?.trim().toLowerCase();

    if (!rawArg || rawArg === 'bot' || rawArg === 'start') {
      const existing = tttManager.getActive(ctx.message.chatId);
      if (existing && !rawArg) {
        const turnName = existing.turn === 'X' ? existing.playerXLabel : existing.playerOLabel;
        await ctx.reply(
          `*Tic-Tac-Toe Aktif*\n${renderTttBoard(existing.board)}\n\nGiliran: *${turnName}* (${existing.turn === 'X' ? '❌' : '⭕'})\nPilih angka: \`${p}ttt <1-9>\``,
        );
        return;
      }
      const res = tttManager.startBotGame(
        ctx.message.chatId,
        ctx.message.senderId,
        formatSenderLabel(ctx),
      );
      if (!res.ok) {
        await ctx.reply(res.reason);
        return;
      }
      await ctx.reply(
        `*Tic-Tac-Toe vs NOVA Bot*\n❌ ${res.session.playerXLabel} vs ⭕ NOVA Bot\n\n${renderTttBoard(res.session.board)}\n\nGiliranmu! Ketik \`${p}ttt <1-9>\``,
      );
      return;
    }

    if (rawArg === 'challenge' || rawArg === 'pvp') {
      const target = ctx.message.mentionedSenderIds?.[0];
      if (!target) {
        await ctx.reply(`Mention lawan untuk duel PvP: \`${p}ttt challenge @user\``);
        return;
      }
      const targetLabel = `@${target.split('@')[0]}`;
      const res = tttManager.challengePlayer(
        ctx.message.chatId,
        ctx.message.senderId,
        formatSenderLabel(ctx),
        target,
        targetLabel,
      );
      if (!res.ok) {
        await ctx.reply(res.reason);
        return;
      }
      await ctx.reply(
        `*Tantangan Tic-Tac-Toe!*\n${res.session.playerXLabel} menantang ${targetLabel}.\nKetik \`${p}ttt accept\` untuk menerima (berlaku 5 menit).`,
      );
      return;
    }

    if (rawArg === 'accept') {
      const res = tttManager.acceptChallenge(ctx.message.chatId, ctx.message.senderId);
      if (!res.ok) {
        await ctx.reply(res.reason);
        return;
      }
      await ctx.reply(
        `*Tic-Tac-Toe PvP Dimulai!*\n❌ ${res.session.playerXLabel} vs ⭕ ${res.session.playerOLabel}\n\n${renderTttBoard(res.session.board)}\n\nGiliran *${res.session.playerXLabel}* (❌): \`${p}ttt <1-9>\``,
      );
      return;
    }

    if (rawArg === 'resign' || rawArg === 'stop' || rawArg === 'cancel') {
      const res = tttManager.resign(ctx.message.chatId, ctx.message.senderId);
      if (!res.ok) {
        await ctx.reply(res.reason);
        return;
      }
      if (!res.winnerMark) {
        await ctx.reply('Tantangan Tic-Tac-Toe dibatalkan.');
        return;
      }
      const winnerLabel =
        res.winnerMark === 'X' ? res.session.playerXLabel : res.session.playerOLabel;
      await ctx.reply(`Game diakhiri (menyerah). Pemenang: *${winnerLabel}*!`);
      return;
    }

    const cell = Number(rawArg);
    if (!Number.isInteger(cell) || cell < 1 || cell > 9) {
      await ctx.reply(
        `Format: \`${p}ttt\`, \`${p}ttt <1-9>\`, \`${p}ttt challenge @user\`, \`${p}ttt accept\`, \`${p}ttt resign\``,
      );
      return;
    }

    const move = tttManager.makeMove(ctx.message.chatId, ctx.message.senderId, cell);
    if (!move.ok) {
      await ctx.reply(move.reason);
      return;
    }

    const boardText = renderTttBoard(move.session.board);
    const botNote = move.botMoveCell ? `\nBot memilih kotak *${move.botMoveCell}*.` : '';

    if (move.outcome === 'draw') {
      await ctx.reply(`*SERI!*${botNote}\n\n${boardText}`);
      return;
    }

    if (move.outcome === 'X' || move.outcome === 'O') {
      const winnerId =
        move.outcome === 'X' ? move.session.playerX : move.session.playerO;
      const winnerLabel =
        move.outcome === 'X' ? move.session.playerXLabel : move.session.playerOLabel;

      let bonusLine = '';
      if (winnerId !== 'BOT') {
        const userId =
          winnerId === ctx.message.senderId
            ? await ensureCallerUserId(ctx)
            : null;
        const service = getProgressionService(ctx);
        if (userId && service) {
          const ach = await service.tryUnlockAchievement(userId, 'ttt_winner').catch(() => null);
          if (ach) {
            bonusLine += `\n${ach.emoji} Achievement unlocked: *${ach.title}* (+${ach.rewardTokens} token)!`;
          }
        }
        if (userId && ctx.walletRepository) {
          await ctx.walletRepository
            .transact({
              userId,
              amount: 15,
              txType: 'reward',
              reason: 'tictactoe:win',
            })
            .then((w) => {
              bonusLine += `\n+15 token! Saldo: *${w.balance}* token.`;
            })
            .catch(() => undefined);
        }
      }

      await ctx.reply(
        `*PEMENANG: ${winnerLabel}!*${botNote}\n\n${boardText}${bonusLine}`,
      );
      return;
    }

    const nextLabel =
      move.session.turn === 'X' ? move.session.playerXLabel : move.session.playerOLabel;
    const nextMark = move.session.turn === 'X' ? '❌' : '⭕';
    await ctx.reply(
      `*Tic-Tac-Toe*${botNote}\n\n${boardText}\n\nGiliran: *${nextLabel}* (${nextMark}) — \`${p}ttt <1-9>\``,
    );
  },
};

const musicCommand: CommandHandler = {
  name: 'music',
  aliases: ['song'],
  description: 'Search music tracks & preview metadata (!music <query>)',
  permission: 'public',
  cooldownMs: 3000,
  slow: true,
  async execute(ctx) {
    const query = ctx.command.rawArgs.trim();
    if (!query) {
      await ctx.reply(`Gunakan: \`${ctx.command.prefix}music <judul atau artis>\``);
      return;
    }

    try {
      const tracks = await musicService.searchMusic(query);
      if (tracks.length === 0) {
        await ctx.reply(`Tidak ditemukan hasil musik untuk "${query}".`);
        return;
      }

      const lines = tracks.map((t, idx) => {
        const meta = [
          t.genre,
          t.releaseYear,
          t.durationSec ? formatDuration(t.durationSec) : null,
        ]
          .filter(Boolean)
          .join(' • ');
        const urlPart = t.trackUrl ? `\n   🔗 ${t.trackUrl}` : '';
        return `${idx + 1}. *${t.title}* — ${t.artist}\n   💿 ${t.album}${meta ? ` (${meta})` : ''}${urlPart}`;
      });

      await ctx.reply(
        `🎵 *Hasil Pencarian Musik (${tracks[0]!.source.toUpperCase()})*\n\n${lines.join('\n\n')}`,
      );
    } catch (err) {
      ctx.logger.warn({ err: redactSecrets(String(err)) }, 'Music lookup failed');
      await ctx.reply('Gagal mengambil data musik saat ini. Coba lagi nanti.');
    }
  },
};

const lyricsCommand: CommandHandler = {
  name: 'lyrics',
  aliases: ['lirik'],
  description: 'Search song lyrics (!lyrics <judul / artis - judul>)',
  permission: 'public',
  cooldownMs: 3000,
  slow: true,
  async execute(ctx) {
    const query = ctx.command.rawArgs.trim();
    if (!query) {
      await ctx.reply(`Gunakan: \`${ctx.command.prefix}lyrics <artis - judul lagu>\``);
      return;
    }

    try {
      const res = await musicService.searchLyrics(query);
      if (!res) {
        await ctx.reply(`Lirik tidak ditemukan untuk "${query}". Coba sertakan nama artis.`);
        return;
      }

      const albumLine = res.album ? `\n💿 ${res.album}` : '';
      await ctx.reply(
        `🎤 *${res.title}* — *${res.artist}*${albumLine}\n_(Sumber: ${res.source})_\n\n${res.lyrics}`,
      );
    } catch (err) {
      ctx.logger.warn({ err: redactSecrets(String(err)) }, 'Lyrics lookup failed');
      await ctx.reply('Gagal mengambil lirik lagu saat ini. Coba lagi nanti.');
    }
  },
};

const xpCommand: CommandHandler = {
  name: 'xp',
  aliases: ['level', 'rank'],
  description: 'View your global XP, Level, and command progress',
  permission: 'public',
  cooldownMs: 2000,
  async execute(ctx) {
    if (!ctx.progressionRepository) {
      await ctx.reply('Sistem XP belum tersedia.');
      return;
    }
    const userId = await ensureCallerUserId(ctx);
    if (!userId) {
      await ctx.reply('Profil user belum siap. Coba kirim perintah lagi.');
      return;
    }

    const record = await ctx.progressionRepository.getByUser(userId);
    const xp = record?.xp ?? 0;
    const level = record?.level ?? calculateLevelFromXp(xp);
    const currentFloor = xpRequiredForLevel(level);
    const nextTarget = xpRequiredForLevel(level + 1);
    const progress = Math.max(0, xp - currentFloor);
    const needed = Math.max(1, nextTarget - currentFloor);
    const pct = Math.min(100, Math.round((progress / needed) * 100));

    await ctx.reply(
      `⭐ *Level & XP — ${formatSenderLabel(ctx)}*\n` +
        `• Level: *${level}*\n` +
        `• Total XP: *${xp}* (${progress}/${needed} menuju Lv.${level + 1} — ${pct}%)\n` +
        `• Total Perintah: *${record?.totalCommands ?? 0}*\n` +
        `_(XP pasif bertambah tiap 45 detik saat aktif memakai bot)_`,
    );
  },
};

const xptopCommand: CommandHandler = {
  name: 'xptop',
  aliases: ['leveltop'],
  description: 'View global XP leaderboard',
  permission: 'public',
  cooldownMs: 5000,
  async execute(ctx) {
    if (!ctx.progressionRepository) {
      await ctx.reply('Leaderboard XP belum tersedia.');
      return;
    }
    const rows = await ctx.progressionRepository.getLeaderboard(10);
    if (rows.length === 0) {
      await ctx.reply('Belum ada data XP di leaderboard.');
      return;
    }

    const lines: string[] = [];
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i]!;
      const label = `Player-${r.userId.slice(0, 6)}`;
      lines.push(`${i + 1}. *${label}* — Lv.${r.level} (${r.xp} XP)`);
    }

    await ctx.reply(`🏆 *Global XP Leaderboard*\n\n${lines.join('\n')}`);
  },
};

const inventoryCommand: CommandHandler = {
  name: 'inventory',
  aliases: ['inv', 'bag'],
  description: 'View your RPG & item inventory (!inventory)',
  permission: 'public',
  cooldownMs: 2000,
  async execute(ctx) {
    if (!ctx.inventoryRepository) {
      await ctx.reply('Sistem inventory belum tersedia.');
      return;
    }
    const userId = await ensureCallerUserId(ctx);
    if (!userId) {
      await ctx.reply('Profil user belum siap.');
      return;
    }
    const items = await ctx.inventoryRepository.listByUser(userId);
    if (items.length === 0) {
      await ctx.reply(
        `🎒 *Inventory Kosong*\nBeli item di \`${ctx.command.prefix}rpg shop\` atau berburu di \`${ctx.command.prefix}rpg hunt\`.`,
      );
      return;
    }

    const lines = items.map((entry) => {
      const def = ITEM_CATALOG[entry.itemKey];
      const label = def ? `${def.emoji} *${def.name}* (\`${entry.itemKey}\`)` : `📦 \`${entry.itemKey}\``;
      const desc = def ? ` — ${def.description}` : '';
      return `• ${label} x*${entry.qty}*${desc}`;
    });

    await ctx.reply(
      `🎒 *Inventory — ${formatSenderLabel(ctx)}*\n\n${lines.join('\n')}\n\nPakai: \`${ctx.command.prefix}rpg use <item>\` | Jual: \`${ctx.command.prefix}rpg sell <item> [qty]\``,
    );
  },
};

const achievementsCommand: CommandHandler = {
  name: 'achievements',
  aliases: ['ach', 'badges'],
  description: 'View unlocked & locked achievements (!achievements)',
  permission: 'public',
  cooldownMs: 2000,
  async execute(ctx) {
    if (!ctx.achievementRepository) {
      await ctx.reply('Sistem achievement belum tersedia.');
      return;
    }
    const userId = await ensureCallerUserId(ctx);
    if (!userId) {
      await ctx.reply('Profil user belum siap.');
      return;
    }

    const unlocked = await ctx.achievementRepository.listByUser(userId);
    const unlockedSet = new Set(unlocked.map((u) => u.achievementKey));
    const allDefs = Object.values(ACHIEVEMENT_CATALOG);

    const lines = allDefs.map((def) => {
      const done = unlockedSet.has(def.key);
      return `${done ? '✅' : '🔒'} ${def.emoji} *${def.title}* (+${def.rewardTokens} token)\n   ${def.description}`;
    });

    await ctx.reply(
      `🏅 *Achievements (${unlockedSet.size}/${allDefs.length})*\n\n${lines.join('\n')}`,
    );
  },
};

const rpgCommand: CommandHandler = {
  name: 'rpg',
  description:
    'Text RPG adventure (!rpg [start warrior|mage|rogue|status|hunt|heal|shop|buy|use|sell])',
  permission: 'public',
  cooldownMs: 2000,
  async execute(ctx) {
    const service = getProgressionService(ctx);
    if (!service) {
      await ctx.reply('Sistem RPG belum tersedia.');
      return;
    }
    const userId = await ensureCallerUserId(ctx);
    if (!userId) {
      await ctx.reply('Profil user belum siap.');
      return;
    }

    const p = ctx.command.prefix;
    const sub = ctx.command.args[0]?.trim().toLowerCase() ?? 'status';

    if (sub === 'start') {
      const clsRaw = ctx.command.args[1]?.trim().toLowerCase() as RpgHeroClass | undefined;
      if (!clsRaw || !['warrior', 'mage', 'rogue'].includes(clsRaw)) {
        await ctx.reply(
          `Pilih class hero:\n` +
            `• \`warrior\` — 🛡️ HP 130 / ATK 16 / DEF 12\n` +
            `• \`mage\` — 🔮 HP 95 / ATK 22 / DEF 7\n` +
            `• \`rogue\` — 🗡️ HP 110 / ATK 19 / DEF 9\n\n` +
            `Contoh: \`${p}rpg start warrior\``,
        );
        return;
      }
      const res = await service.startRpgHero(userId, clsRaw);
      if (!res.ok) {
        await ctx.reply(res.reason);
        return;
      }
      const meta = RPG_CLASS_BASE_STATS[res.profile.heroClass];
      const achNote = res.unlocked
        ? `\n${res.unlocked.emoji} Achievement: *${res.unlocked.title}* (+${res.unlocked.rewardTokens} token)`
        : '';
      await ctx.reply(
        `⚔️ *Hero Tercipta!*\nClass: ${meta.emoji} *${meta.label}*\nHP: ${res.profile.hp}/${res.profile.maxHp} | ATK: ${res.profile.atk} | DEF: ${res.profile.def}\nBonus awal: 2x 🧪 Health Potion!${achNote}\n\nMulai berburu dengan \`${p}rpg hunt\`!`,
      );
      return;
    }

    if (sub === 'hunt' || sub === 'battle' || sub === 'fight') {
      const res = await service.huntMonster(userId);
      if (!res.ok) {
        await ctx.reply(res.reason);
        return;
      }
      const lines = [
        res.won
          ? `⚔️ *MENANG melawan ${res.monsterName}!*`
          : `💀 *KALAH melawan ${res.monsterName}...*`,
        `• Damage diberi: ${res.damageDealt} | Damage diterima: ${res.damageTaken}`,
        `• Reward: +${res.xpGained} RPG XP${res.tokensGained > 0 ? ` | +${res.tokensGained} token` : ''}`,
      ];
      if (res.droppedItem) {
        lines.push(`• Loot Drop: ${res.droppedItem.emoji} *${res.droppedItem.name}* x1`);
      }
      if (res.leveledUp) {
        lines.push(`🎉 *LEVEL UP!* Hero naik ke RPG Lv.${res.profile.rpgLevel}!`);
      }
      for (const ach of res.unlocked) {
        lines.push(`${ach.emoji} Achievement: *${ach.title}* (+${ach.rewardTokens} token)`);
      }
      lines.push(
        `\n❤️ HP: ${res.profile.hp}/${res.profile.maxHp} | ⚡ Stamina: ${res.profile.stamina}/100`,
      );
      await ctx.reply(lines.join('\n'));
      return;
    }

    if (sub === 'heal' || sub === 'rest') {
      const res = await service.healHero(userId);
      await ctx.reply(res.ok ? res.message : res.reason);
      return;
    }

    if (sub === 'shop') {
      const shopItems = Object.values(ITEM_CATALOG).filter((item) => item.price > 0);
      const lines = shopItems.map(
        (item) =>
          `• ${item.emoji} *${item.name}* (\`${item.key}\`) — *${item.price} token*\n  ${item.description}`,
      );
      await ctx.reply(
        `🏪 *RPG Item Shop*\n\n${lines.join('\n')}\n\nBeli: \`${p}rpg buy <item_key> [qty]\``,
      );
      return;
    }

    if (sub === 'buy') {
      const itemKey = ctx.command.args[1];
      if (!itemKey) {
        await ctx.reply(`Gunakan: \`${p}rpg buy <item_key> [qty]\` (lihat daftar di \`${p}rpg shop\`).`);
        return;
      }
      const qty = ctx.command.args[2] ? Number(ctx.command.args[2]) : 1;
      const res = await service.buyItem(userId, itemKey, qty);
      await ctx.reply(res.ok ? res.message : res.reason);
      return;
    }

    if (sub === 'use') {
      const itemKey = ctx.command.args[1];
      if (!itemKey) {
        await ctx.reply(`Gunakan: \`${p}rpg use <item_key>\``);
        return;
      }
      const res = await service.useItem(userId, itemKey);
      await ctx.reply(res.ok ? res.message : res.reason);
      return;
    }

    if (sub === 'sell') {
      const itemKey = ctx.command.args[1];
      if (!itemKey) {
        await ctx.reply(`Gunakan: \`${p}rpg sell <item_key> [qty]\``);
        return;
      }
      const qty = ctx.command.args[2] ? Number(ctx.command.args[2]) : 1;
      const res = await service.sellItem(userId, itemKey, qty);
      await ctx.reply(res.ok ? res.message : res.reason);
      return;
    }

    // Default: status / profile
    const profile = await service.getOrSyncRpgProfile(userId);
    if (!profile) {
      await ctx.reply(
        `⚔️ *NOVA Text RPG*\nKamu belum memiliki karakter.\nMulai dengan: \`${p}rpg start warrior|mage|rogue\``,
      );
      return;
    }
    const meta = RPG_CLASS_BASE_STATS[profile.heroClass];
    const nextXp = xpRequiredForLevel(profile.rpgLevel + 1);
    await ctx.reply(
      `${meta.emoji} *RPG Status — ${formatSenderLabel(ctx)}*\n` +
        `• Class: *${meta.label}* (Lv.${profile.rpgLevel})\n` +
        `• ❤️ HP: *${profile.hp}/${profile.maxHp}* | ⚡ Stamina: *${profile.stamina}/100*\n` +
        `• ⚔️ ATK: *${profile.atk}* | 🛡️ DEF: *${profile.def}*\n` +
        `• ✨ RPG XP: *${profile.rpgXp}/${nextXp}*\n` +
        `• 🏆 W/L: *${profile.wins}/${profile.losses}*\n\n` +
        `Aksi: \`${p}rpg hunt\`, \`${p}rpg heal\`, \`${p}rpg shop\`, \`${p}inv\``,
    );
  },
};

export const progressionRpgPlugin: Plugin = {
  name: 'progression-rpg',
  version: '1.0.0',
  description: 'Tic-Tac-Toe, Music & Lyrics lookup, Global XP/Leveling, Inventory, Achievements, and Text RPG',
  defaultEnabled: true,
  defaultConfig: {},
  commands: [
    tttCommand,
    musicCommand,
    lyricsCommand,
    xpCommand,
    xptopCommand,
    inventoryCommand,
    achievementsCommand,
    rpgCommand,
  ],
};

export default progressionRpgPlugin;
