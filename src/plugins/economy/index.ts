import { randomInt } from 'node:crypto';
import { normalizeLid, normalizePhoneNumber } from '../../core/owner-auth.js';
import type { CommandContext, CommandHandler, Plugin } from '../../core/types.js';

export const DAILY_REWARD_AMOUNT = 150;
export const DEFAULT_GAME_BET = 50;
export const MIN_GAME_BET = 10;
export const MAX_GAME_BET = 1000;

export interface GachaOutcome {
  tier: 'Miss' | 'Common' | 'Rare' | 'Epic' | 'Jackpot';
  multiplier: number;
  payout: number;
}

export function resolveGachaOutcome(bet: number, roll = randomInt(0, 100)): GachaOutcome {
  if (roll < 45) {
    return { tier: 'Miss', multiplier: 0, payout: 0 };
  }
  if (roll < 80) {
    return { tier: 'Common', multiplier: 1.2, payout: Math.round(bet * 1.2) };
  }
  if (roll < 95) {
    return { tier: 'Rare', multiplier: 2, payout: bet * 2 };
  }
  if (roll < 99) {
    return { tier: 'Epic', multiplier: 3, payout: bet * 3 };
  }
  return { tier: 'Jackpot', multiplier: 5, payout: bet * 5 };
}

const SLOT_SYMBOLS = ['🍒', '🍋', '🍇', '🔔', '💎', '7️⃣'] as const;

export interface SlotOutcome {
  reels: [string, string, string];
  label: string;
  payout: number;
}

export function resolveSlotOutcome(
  bet: number,
  reels: [string, string, string] = [
    SLOT_SYMBOLS[randomInt(0, SLOT_SYMBOLS.length)]!,
    SLOT_SYMBOLS[randomInt(0, SLOT_SYMBOLS.length)]!,
    SLOT_SYMBOLS[randomInt(0, SLOT_SYMBOLS.length)]!,
  ],
): SlotOutcome {
  const [r1, r2, r3] = reels;
  if (r1 === r2 && r2 === r3) {
    if (r1 === '7️⃣') {
      return { reels, label: 'JACKPOT 777 (10x)', payout: bet * 10 };
    }
    if (r1 === '💎') {
      return { reels, label: 'TRIPLE DIAMOND (5x)', payout: bet * 5 };
    }
    return { reels, label: 'TRIPLE MATCH (3x)', payout: bet * 3 };
  }

  if (r1 === r2 || r2 === r3 || r1 === r3) {
    return { reels, label: 'DOUBLE MATCH (1.5x)', payout: Math.round(bet * 1.5) };
  }

  return { reels, label: 'NO MATCH (0x)', payout: 0 };
}

function parseBetAmount(rawArg: string | undefined): number {
  if (!rawArg) {
    return DEFAULT_GAME_BET;
  }
  if (!/^\d+$/.test(rawArg.trim())) {
    throw new Error('Bet must be a positive whole number.');
  }
  const bet = Number(rawArg.trim());
  if (!Number.isSafeInteger(bet) || bet < MIN_GAME_BET || bet > MAX_GAME_BET) {
    throw new Error(`Bet must be between ${MIN_GAME_BET} and ${MAX_GAME_BET} tokens.`);
  }
  return bet;
}

async function ensureCallerUserId(ctx: CommandContext): Promise<string> {
  if (ctx.userId) {
    return ctx.userId;
  }
  if (!ctx.userRepository) {
    throw new Error('User storage is unavailable.');
  }
  const user = await ctx.userRepository.upsertMinimalUser({
    phoneNumber: ctx.message.senderPhoneNumber,
    lid: ctx.message.senderLid,
    displayName: ctx.message.senderName,
    role: ctx.isOwner ? 'owner' : 'user',
  });
  if (!user) {
    throw new Error('Could not resolve your user identity.');
  }
  return user.id;
}

const balanceCommand: CommandHandler = {
  name: 'bal',
  aliases: ['wallet'],
  description: 'Check your virtual NOVA Token balance and recent transactions',
  permission: 'public',
  cooldownMs: 2000,
  async execute(ctx) {
    if (!ctx.walletRepository) {
      await ctx.reply('Wallet service is unavailable.');
      return;
    }

    try {
      const userId = await ensureCallerUserId(ctx);
      const wallet = await ctx.walletRepository.getWallet(userId, 5);
      const lines = [
        `*NOVA Token Wallet* _(virtual entertainment tokens)_`,
        `- Balance: *${wallet.balance}* tokens`,
        `- Total Earned: ${wallet.lifetimeEarned}`,
        `- Total Spent: ${wallet.lifetimeSpent}`,
      ];

      if (wallet.recentTransactions.length > 0) {
        lines.push('', '*Recent Transactions*');
        for (const tx of wallet.recentTransactions) {
          const sign = tx.amount > 0 ? `+${tx.amount}` : `${tx.amount}`;
          lines.push(`- ${sign} (${tx.reason}) -> ${tx.balanceAfter}`);
        }
      }

      await ctx.reply(lines.join('\n'));
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      await ctx.reply(`Failed to fetch wallet: ${msg}`);
    }
  },
};

const dailyCommand: CommandHandler = {
  name: 'daily',
  description: 'Claim your daily virtual NOVA Token reward (24h cooldown)',
  permission: 'public',
  cooldownMs: 5000,
  async execute(ctx) {
    if (!ctx.walletRepository) {
      await ctx.reply('Wallet service is unavailable.');
      return;
    }

    try {
      const userId = await ensureCallerUserId(ctx);
      const res = await ctx.walletRepository.claimDaily(userId, DAILY_REWARD_AMOUNT);
      if (!res.claimed) {
        const remainingMs = Math.max(0, new Date(res.nextClaimAt).getTime() - Date.now());
        const hours = Math.floor(remainingMs / 3600000);
        const minutes = Math.ceil((remainingMs % 3600000) / 60000);
        await ctx.reply(
          `Daily reward already claimed. Come back in ${hours}h ${minutes}m.\nCurrent balance: *${res.balance}* tokens.`,
        );
        return;
      }

      await ctx.reply(
        `Claimed *+${res.rewardAmount}* virtual NOVA Tokens!\nNew balance: *${res.balance}* tokens.`,
      );
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      await ctx.reply(`Daily claim failed: ${msg}`);
    }
  },
};

const giveCommand: CommandHandler = {
  name: 'give',
  description: 'Transfer virtual NOVA Tokens to another user (reply, @tag, or phone number)',
  permission: 'public',
  cooldownMs: 3000,
  async execute(ctx) {
    if (!ctx.walletRepository || !ctx.userRepository) {
      await ctx.reply('Wallet service is unavailable.');
      return;
    }

    const args = ctx.command.args;
    const hasMentionOrQuote =
      Boolean(ctx.message.quotedSenderId) || (ctx.message.mentionedSenderIds?.length ?? 0) > 0;

    let targetPhone: string | null = null;
    let targetLid: string | null = null;
    let amountRaw: string | undefined;

    if (ctx.message.quotedSenderId && args.length === 1) {
      const jid = ctx.message.quotedSenderId;
      targetPhone = normalizePhoneNumber(jid);
      targetLid = normalizeLid(jid);
      amountRaw = args[0];
    } else if (args.length >= 2) {
      const targetArg = args[0]!;
      amountRaw = args[1];
      if (ctx.message.mentionedSenderIds && ctx.message.mentionedSenderIds.length > 0 && targetArg.startsWith('@')) {
        const jid = ctx.message.mentionedSenderIds[0]!;
        targetPhone = normalizePhoneNumber(jid);
        targetLid = normalizeLid(jid);
      } else {
        targetPhone = normalizePhoneNumber(targetArg);
      }
    } else if (hasMentionOrQuote && args.length === 1) {
      const jid = ctx.message.mentionedSenderIds?.[0] ?? ctx.message.quotedSenderId!;
      targetPhone = normalizePhoneNumber(jid);
      targetLid = normalizeLid(jid);
      amountRaw = args[0];
    }

    if ((!targetPhone && !targetLid) || !amountRaw || !/^\d+$/.test(amountRaw)) {
      await ctx.reply(
        `Usage: ${ctx.command.prefix}give <@tag|number> <amount> (or reply to a message with ${ctx.command.prefix}give <amount>)`,
      );
      return;
    }

    const amount = Number(amountRaw);
    if (!Number.isSafeInteger(amount) || amount <= 0) {
      await ctx.reply('Transfer amount must be a positive whole number.');
      return;
    }

    try {
      const fromUserId = await ensureCallerUserId(ctx);
      const targetUser = await ctx.userRepository.upsertMinimalUser({
        phoneNumber: targetPhone,
        lid: targetLid,
        displayName: null,
        role: 'user',
      });

      if (!targetUser) {
        await ctx.reply('Could not resolve recipient user.');
        return;
      }

      if (targetUser.id === fromUserId) {
        await ctx.reply('You cannot transfer tokens to yourself.');
        return;
      }

      const res = await ctx.walletRepository.transfer({
        fromUserId,
        toUserId: targetUser.id,
        amount,
        reason: 'User transfer',
      });

      await ctx.reply(
        `Transferred *${amount}* virtual NOVA Tokens!\nYour balance: *${res.fromBalance}* tokens.`,
      );
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      await ctx.reply(`Transfer failed: ${msg}`);
    }
  },
};

const gachaCommand: CommandHandler = {
  name: 'gacha',
  description: 'Play virtual NOVA Token gacha (probabilities: 45% 0x, 35% 1.2x, 15% 2x, 4% 3x, 1% 5x)',
  permission: 'public',
  cooldownMs: 5000,
  async execute(ctx) {
    if (!ctx.walletRepository) {
      await ctx.reply('Wallet service is unavailable.');
      return;
    }

    let bet: number;
    try {
      bet = parseBetAmount(ctx.command.args[0]);
    } catch (error) {
      await ctx.reply(error instanceof Error ? error.message : String(error));
      return;
    }

    try {
      const userId = await ensureCallerUserId(ctx);
      const debited = await ctx.walletRepository.transact({
        userId,
        amount: -bet,
        txType: 'debit',
        reason: 'Gacha spin',
      });

      const outcome = resolveGachaOutcome(bet);
      let finalBalance = debited.balance;

      if (outcome.payout > 0) {
        const credited = await ctx.walletRepository.transact({
          userId,
          amount: outcome.payout,
          txType: 'reward',
          reason: `Gacha win (${outcome.tier})`,
        });
        finalBalance = credited.balance;
      }

      const net = outcome.payout - bet;
      const netLabel = net >= 0 ? `+${net}` : `${net}`;
      await ctx.reply(
        `*Gacha Result: ${outcome.tier}* (${outcome.multiplier}x)\n- Bet: ${bet}\n- Payout: ${outcome.payout} (${netLabel})\n- Balance: *${finalBalance}* tokens`,
      );
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      await ctx.reply(`Gacha failed: ${msg}`);
    }
  },
};

const slotCommand: CommandHandler = {
  name: 'slot',
  description: 'Play the 3-reel emoji slot machine with virtual NOVA Tokens',
  permission: 'public',
  cooldownMs: 5000,
  async execute(ctx) {
    if (!ctx.walletRepository) {
      await ctx.reply('Wallet service is unavailable.');
      return;
    }

    let bet: number;
    try {
      bet = parseBetAmount(ctx.command.args[0]);
    } catch (error) {
      await ctx.reply(error instanceof Error ? error.message : String(error));
      return;
    }

    try {
      const userId = await ensureCallerUserId(ctx);
      const debited = await ctx.walletRepository.transact({
        userId,
        amount: -bet,
        txType: 'debit',
        reason: 'Slot spin',
      });

      const outcome = resolveSlotOutcome(bet);
      let finalBalance = debited.balance;

      if (outcome.payout > 0) {
        const credited = await ctx.walletRepository.transact({
          userId,
          amount: outcome.payout,
          txType: 'reward',
          reason: `Slot win (${outcome.label})`,
        });
        finalBalance = credited.balance;
      }

      const net = outcome.payout - bet;
      const netLabel = net >= 0 ? `+${net}` : `${net}`;
      await ctx.reply(
        `[ ${outcome.reels.join(' | ')} ]\n*${outcome.label}*\n- Bet: ${bet}\n- Payout: ${outcome.payout} (${netLabel})\n- Balance: *${finalBalance}* tokens`,
      );
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      await ctx.reply(`Slot failed: ${msg}`);
    }
  },
};

const leaderboardCommand: CommandHandler = {
  name: 'top',
  aliases: ['leaderboard'],
  description: 'Show top 10 virtual NOVA Token balances',
  permission: 'public',
  cooldownMs: 3000,
  async execute(ctx) {
    if (!ctx.walletRepository) {
      await ctx.reply('Wallet service is unavailable.');
      return;
    }

    try {
      const entries = await ctx.walletRepository.getLeaderboard(10);
      if (entries.length === 0) {
        await ctx.reply('No wallets recorded yet.');
        return;
      }

      const lines = ['*NOVA Token Leaderboard* _(virtual entertainment tokens)_'];
      entries.forEach((entry, idx) => {
        const label =
          entry.displayName ??
          (entry.phoneNumber ? `...${entry.phoneNumber.slice(-4)}` : entry.userId.slice(0, 8));
        lines.push(`${idx + 1}. ${label} — *${entry.balance}* tokens`);
      });

      await ctx.reply(lines.join('\n'));
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      await ctx.reply(`Leaderboard failed: ${msg}`);
    }
  },
};

export const economyPlugin: Plugin = {
  name: 'economy',
  version: '1.0.0',
  description: 'Virtual NOVA Token wallet, daily rewards, transfers, and mini-games',
  defaultEnabled: true,
  defaultConfig: {},
  commands: [
    balanceCommand,
    dailyCommand,
    giveCommand,
    gachaCommand,
    slotCommand,
    leaderboardCommand,
  ],
};

export default economyPlugin;
