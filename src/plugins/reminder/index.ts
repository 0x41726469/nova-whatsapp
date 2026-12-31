import type { CommandContext, CommandHandler, Plugin } from '../../core/types.js';

export const MIN_REMINDER_DURATION_MS = 30 * 1000;
export const MAX_REMINDER_DURATION_MS = 90 * 24 * 60 * 60 * 1000;
export const MAX_ACTIVE_REMINDERS_PER_USER = 10;

const UNIT_MS: Record<string, number> = {
  s: 1000,
  m: 60 * 1000,
  h: 60 * 60 * 1000,
  d: 24 * 60 * 60 * 1000,
};

/**
 * Parses compact durations like `30s`, `10m`, `2h`, `1d`, or `1h30m` into milliseconds.
 */
export function parseReminderDurationMs(rawDuration: string): number {
  const input = rawDuration.trim().toLowerCase();
  if (!input) {
    throw new Error('Duration cannot be empty.');
  }

  const tokenRegex = /(\d+)([smhd])/g;
  let totalMs = 0;
  let matchedLength = 0;

  for (const match of input.matchAll(tokenRegex)) {
    const amount = Number(match[1]);
    const unit = match[2]!;
    const unitMs = UNIT_MS[unit];
    if (!Number.isSafeInteger(amount) || amount <= 0 || !unitMs) {
      throw new Error(`Invalid duration segment "${match[0]}".`);
    }
    totalMs += amount * unitMs;
    matchedLength += match[0].length;
  }

  if (matchedLength !== input.length || totalMs <= 0) {
    throw new Error('Invalid duration format. Examples: 30s, 10m, 1h30m, 2d');
  }

  if (totalMs < MIN_REMINDER_DURATION_MS) {
    throw new Error('Minimum reminder duration is 30s.');
  }
  if (totalMs > MAX_REMINDER_DURATION_MS) {
    throw new Error('Maximum reminder duration is 90d.');
  }

  return totalMs;
}

export function formatRemainingTime(runAtIso: string, nowMs = Date.now()): string {
  const diffMs = Math.max(0, new Date(runAtIso).getTime() - nowMs);
  const totalSeconds = Math.floor(diffMs / 1000);
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  const parts: string[] = [];
  if (days > 0) parts.push(`${days}d`);
  if (hours > 0) parts.push(`${hours}h`);
  if (minutes > 0) parts.push(`${minutes}m`);
  if (parts.length === 0 || seconds > 0) parts.push(`${seconds}s`);
  return parts.join(' ');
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

const remindCommand: CommandHandler = {
  name: 'remind',
  description: 'Schedule a reminder (e.g. !remind 10m Drink water) or cancel one (!remind cancel <id>)',
  permission: 'public',
  cooldownMs: 3000,
  async execute(ctx) {
    if (!ctx.scheduledTaskRepository) {
      await ctx.reply('Reminder service is unavailable.');
      return;
    }

    const [firstArg, ...restArgs] = ctx.command.args;
    if (!firstArg) {
      await ctx.reply(
        `Usage:\n- ${ctx.command.prefix}remind <duration> <message> (e.g. 30s, 10m, 1h30m, 2d)\n- ${ctx.command.prefix}reminders\n- ${ctx.command.prefix}remind cancel <id>`,
      );
      return;
    }

    try {
      const userId = await ensureCallerUserId(ctx);

      if (firstArg.toLowerCase() === 'cancel') {
        const targetId = restArgs[0]?.trim();
        if (!targetId) {
          await ctx.reply(`Usage: ${ctx.command.prefix}remind cancel <id>`);
          return;
        }
        const cancelled = await ctx.scheduledTaskRepository.cancelByUser(targetId, userId);
        await ctx.reply(
          cancelled
            ? `Reminder \`${targetId}\` cancelled.`
            : `No active pending reminder matching \`${targetId}\` found for your account.`,
        );
        return;
      }

      const durationMs = parseReminderDurationMs(firstArg);
      const messageText = restArgs.join(' ').trim();
      if (!messageText) {
        await ctx.reply(`Please provide a reminder message: ${ctx.command.prefix}remind ${firstArg} <message>`);
        return;
      }

      const activeCount = await ctx.scheduledTaskRepository.countActiveByUser(userId);
      if (activeCount >= MAX_ACTIVE_REMINDERS_PER_USER) {
        await ctx.reply(
          `You have reached the limit of ${MAX_ACTIVE_REMINDERS_PER_USER} active reminders. Cancel one first.`,
        );
        return;
      }

      const runAt = new Date(Date.now() + durationMs);
      const created = await ctx.scheduledTaskRepository.createTask({
        userId,
        chatId: ctx.message.chatId,
        taskType: 'reminder',
        payload: { message: messageText },
        runAt,
      });

      await ctx.reply(
        `Siap, udah gua catet pengingatnya! (ID: \`${created.id.slice(0, 8)}\`)\n- Kapan: ${formatRemainingTime(created.runAt)} lagi\n- Isi: ${messageText}`,
      );
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      await ctx.reply(`Gagal pasang pengingat: ${msg}`);
    }
  },
};

const remindersListCommand: CommandHandler = {
  name: 'reminders',
  description: 'List your active scheduled reminders',
  permission: 'public',
  cooldownMs: 2000,
  async execute(ctx) {
    if (!ctx.scheduledTaskRepository) {
      await ctx.reply('Reminder service is unavailable.');
      return;
    }

    try {
      const userId = await ensureCallerUserId(ctx);
      const list = await ctx.scheduledTaskRepository.listActiveByUser(userId);
      if (list.length === 0) {
        await ctx.reply('You have no active reminders.');
        return;
      }

      const lines = ['*Your Active Reminders*'];
      for (const task of list) {
        const text = typeof task.payload.message === 'string' ? task.payload.message : '(no text)';
        lines.push(`- \`${task.id.slice(0, 8)}\` | in ${formatRemainingTime(task.runAt)} | ${text}`);
      }
      await ctx.reply(lines.join('\n'));
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      await ctx.reply(`Failed to list reminders: ${msg}`);
    }
  },
};

export const reminderPlugin: Plugin = {
  name: 'reminder',
  version: '1.0.0',
  description: 'Persistent scheduled reminders with safe claim-locking',
  defaultEnabled: true,
  defaultConfig: {},
  commands: [remindCommand, remindersListCommand],
};

export default reminderPlugin;
