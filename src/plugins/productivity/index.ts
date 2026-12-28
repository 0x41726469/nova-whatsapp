import { randomUUID } from 'node:crypto';
import { buildDailyBriefingText } from '../../core/productivity-scheduler.js';
import type { TodoPriority } from '../../core/repositories.js';
import type { CommandContext, CommandHandler, Plugin } from '../../core/types.js';
import {
  computeNextRecurrenceRunAt,
  getWibDateParts,
  makeWibDate,
  normalizeRecurrenceRule,
  parseWibDateTimeInput,
} from '../../core/wib-time.js';
import { MAX_ACTIVE_REMINDERS_PER_USER, parseReminderDurationMs } from '../reminder/index.js';

async function ensureCallerUserId(ctx: CommandContext): Promise<string> {
  if (ctx.userId) {
    return ctx.userId;
  }
  if (!ctx.userRepository) {
    throw new Error('User storage tidak tersedia.');
  }
  const user = await ctx.userRepository.upsertMinimalUser({
    phoneNumber: ctx.message.senderPhoneNumber,
    lid: ctx.message.senderLid,
    displayName: ctx.message.senderName,
    role: ctx.isOwner ? 'owner' : 'user',
  });
  if (!user) {
    throw new Error('Identitas user tidak dapat diselesaikan.');
  }
  return user.id;
}

export function validateBookmarkUrl(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('URL bookmark tidak valid.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('URL bookmark hanya boleh menggunakan skema http: atau https:.');
  }
  if (!parsed.hostname) {
    throw new Error('URL bookmark harus memiliki hostname yang valid.');
  }
  return parsed.toString();
}

export function parseTodoAddArgs(raw: string): {
  title: string;
  priority: TodoPriority;
  category: string;
  dueAt: Date | null;
} {
  let working = raw.trim();
  let priority: TodoPriority = 'medium';
  let category = 'general';
  let dueAt: Date | null = null;

  const pMatch = /(?:^|\s)--p\s+(high|med|medium|low)(?=\s|$)/i.exec(working);
  if (pMatch) {
    const val = pMatch[1]!.toLowerCase();
    priority = val === 'med' ? 'medium' : (val as TodoPriority);
    working = working.replace(pMatch[0], ' ');
  }

  const catMatch = /(?:^|\s)--cat\s+(\S+)(?=\s|$)/i.exec(working);
  if (catMatch) {
    category = catMatch[1]!.slice(0, 32);
    working = working.replace(catMatch[0], ' ');
  }

  const dueMatch = /(?:^|\s)--due\s+(\d{4}-\d{2}-\d{2})(?=\s|$)/i.exec(working);
  if (dueMatch) {
    dueAt = parseWibDateTimeInput(dueMatch[1]!);
    working = working.replace(dueMatch[0], ' ');
  }

  const title = working.replace(/\s+/g, ' ').trim();
  if (!title) {
    throw new Error('Judul todo tidak boleh kosong.');
  }
  if (title.length > 200) {
    throw new Error('Judul todo maksimal 200 karakter.');
  }

  return { title, priority, category, dueAt };
}

function parseFirstRunFromTimeOrDuration(rawSpec: string, rule: string, now = new Date()): Date {
  const hhmm = /^(\d{2}):(\d{2})$/.exec(rawSpec.trim());
  if (hhmm) {
    const hour = Number(hhmm[1]);
    const minute = Number(hhmm[2]);
    if (hour < 0 || hour > 23 || minute < 0 || minute > 59) {
      throw new Error('Jam WIB harus antara 00:00 sampai 23:59.');
    }
    const wib = getWibDateParts(now);
    const anchor = makeWibDate(wib.year, wib.month, wib.day, hour, minute, 0);
    if (rule === 'daily' && anchor.getTime() > now.getTime()) {
      return anchor;
    }
    return computeNextRecurrenceRunAt(rule, anchor, now);
  }

  const durationMs = parseReminderDurationMs(rawSpec);
  return new Date(now.getTime() + durationMs);
}

const rremindCommand: CommandHandler = {
  name: 'rremind',
  description: 'Create a recurring reminder (!rremind <daily|weekdays|weekly:0-6|monthly:1-31|interval:2h> <HH:MM|durasi> <pesan>)',
  permission: 'public',
  cooldownMs: 3000,
  async execute(ctx) {
    if (!ctx.scheduledTaskRepository) {
      await ctx.reply('Reminder repository tidak tersedia.');
      return;
    }
    const [rawRule, rawWhen, ...msgParts] = ctx.command.args;
    const messageText = msgParts.join(' ').trim();
    if (!rawRule || !rawWhen || !messageText) {
      await ctx.reply(
        `Gunakan: ${ctx.command.prefix}rremind <daily|weekdays|weekly:0-6|monthly:1-31|interval:2h> <HH:MM|durasi> <pesan>`,
      );
      return;
    }

    try {
      const userId = await ensureCallerUserId(ctx);
      const count = await ctx.scheduledTaskRepository.countActiveByUser(userId);
      if (count >= MAX_ACTIVE_REMINDERS_PER_USER) {
        await ctx.reply(`Batas maksimal ${MAX_ACTIVE_REMINDERS_PER_USER} reminder aktif tercapai.`);
        return;
      }

      const rule = normalizeRecurrenceRule(rawRule);
      const firstRun = parseFirstRunFromTimeOrDuration(rawWhen, rule);
      const created = await ctx.scheduledTaskRepository.createTask({
        userId,
        chatId: ctx.message.chatId,
        taskType: 'reminder',
        payload: { message: messageText },
        runAt: firstRun,
        recurrenceRule: rule,
      });

      const wib = getWibDateParts(firstRun);
      await ctx.reply(
        `Recurring reminder dibuat! (ID: \`${created.id.slice(0, 8)}\`)\n- Aturan: \`${rule}\`\n- Jadwal Berikutnya: ${wib.dateStr} ${wib.timeStr} WIB\n- Pesan: ${messageText}`,
      );
    } catch (error) {
      await ctx.reply(error instanceof Error ? error.message : 'Gagal membuat recurring reminder.');
    }
  },
};

const rlistCommand: CommandHandler = {
  name: 'rlist',
  description: 'List your recurring reminders',
  permission: 'public',
  cooldownMs: 2000,
  async execute(ctx) {
    if (!ctx.scheduledTaskRepository) {
      await ctx.reply('Reminder repository tidak tersedia.');
      return;
    }
    const userId = await ensureCallerUserId(ctx);
    const list = await ctx.scheduledTaskRepository.listRecurringByUser(userId);
    if (list.length === 0) {
      await ctx.reply('Anda belum memiliki recurring reminder aktif.');
      return;
    }
    const lines = ['*Recurring Reminders*', ''];
    for (const r of list) {
      const wib = getWibDateParts(new Date(r.runAt));
      const msg = typeof r.payload.message === 'string' ? r.payload.message : '-';
      const state = r.isPaused ? 'PAUSED' : 'ACTIVE';
      lines.push(
        `- \`${r.id.slice(0, 8)}\` [${state}] \`${r.recurrenceRule}\` -> ${wib.dateStr} ${wib.timeStr} WIB: ${msg}`,
      );
    }
    await ctx.reply(lines.join('\n'));
  },
};

const rpauseCommand: CommandHandler = {
  name: 'rpause',
  description: 'Pause a recurring reminder by ID',
  permission: 'public',
  cooldownMs: 2000,
  async execute(ctx) {
    const id = ctx.command.args[0]?.trim();
    if (!id || !ctx.scheduledTaskRepository) {
      await ctx.reply(`Gunakan: ${ctx.command.prefix}rpause <id>`);
      return;
    }
    const userId = await ensureCallerUserId(ctx);
    const ok = await ctx.scheduledTaskRepository.setRecurringPaused(id, userId, true);
    await ctx.reply(ok ? `Recurring reminder \`${id}\` dijeda.` : `Reminder \`${id}\` tidak ditemukan.`);
  },
};

const rresumeCommand: CommandHandler = {
  name: 'rresume',
  description: 'Resume a paused recurring reminder by ID',
  permission: 'public',
  cooldownMs: 2000,
  async execute(ctx) {
    const id = ctx.command.args[0]?.trim();
    if (!id || !ctx.scheduledTaskRepository) {
      await ctx.reply(`Gunakan: ${ctx.command.prefix}rresume <id>`);
      return;
    }
    const userId = await ensureCallerUserId(ctx);
    const ok = await ctx.scheduledTaskRepository.setRecurringPaused(id, userId, false);
    await ctx.reply(ok ? `Recurring reminder \`${id}\` dilanjutkan.` : `Reminder \`${id}\` tidak ditemukan.`);
  },
};

const rdelCommand: CommandHandler = {
  name: 'rdel',
  description: 'Delete/cancel a recurring reminder by ID',
  permission: 'public',
  cooldownMs: 2000,
  async execute(ctx) {
    const id = ctx.command.args[0]?.trim();
    if (!id || !ctx.scheduledTaskRepository) {
      await ctx.reply(`Gunakan: ${ctx.command.prefix}rdel <id>`);
      return;
    }
    const userId = await ensureCallerUserId(ctx);
    const ok = await ctx.scheduledTaskRepository.cancelByUser(id, userId);
    await ctx.reply(ok ? `Recurring reminder \`${id}\` dihapus.` : `Reminder \`${id}\` tidak ditemukan.`);
  },
};

const todoCommand: CommandHandler = {
  name: 'todo',
  description: 'Manage your personal to-do list (add, list, done, edit, del)',
  permission: 'public',
  cooldownMs: 2000,
  async execute(ctx) {
    if (!ctx.todoRepository) {
      await ctx.reply('Todo repository tidak tersedia.');
      return;
    }
    const userId = await ensureCallerUserId(ctx);
    const sub = ctx.command.args[0]?.toLowerCase() ?? 'list';
    const rest = ctx.command.args.slice(1).join(' ').trim();

    if (sub === 'add') {
      try {
        const parsed = parseTodoAddArgs(rest);
        const created = await ctx.todoRepository.createTodo({
          shortId: randomUUID().slice(0, 6),
          userId,
          ...parsed,
        });
        await ctx.reply(
          `Todo ditambahkan (ID: \`${created.shortId}\`, priority: *${created.priority}*, cat: ${created.category}).`,
        );
      } catch (error) {
        await ctx.reply(error instanceof Error ? error.message : 'Gagal menambah todo.');
      }
      return;
    }

    if (sub === 'done') {
      const id = ctx.command.args[1]?.trim();
      if (!id) {
        await ctx.reply(`Gunakan: ${ctx.command.prefix}todo done <id>`);
        return;
      }
      const updated = await ctx.todoRepository.markDone(userId, id);
      await ctx.reply(
        updated ? `Todo \`${updated.shortId}\` ditandai selesai: ${updated.title}` : `Todo \`${id}\` tidak ditemukan.`,
      );
      return;
    }

    if (sub === 'edit') {
      const id = ctx.command.args[1]?.trim();
      const newTitle = ctx.command.args.slice(2).join(' ').trim();
      if (!id || !newTitle) {
        await ctx.reply(`Gunakan: ${ctx.command.prefix}todo edit <id> <judul baru>`);
        return;
      }
      const updated = await ctx.todoRepository.updateTitle(userId, id, newTitle.slice(0, 200));
      await ctx.reply(updated ? `Todo \`${updated.shortId}\` diperbarui.` : `Todo \`${id}\` tidak ditemukan.`);
      return;
    }

    if (sub === 'del') {
      const id = ctx.command.args[1]?.trim();
      if (!id) {
        await ctx.reply(`Gunakan: ${ctx.command.prefix}todo del <id>`);
        return;
      }
      const deleted = await ctx.todoRepository.deleteByUser(userId, id);
      await ctx.reply(deleted ? `Todo \`${id}\` dihapus.` : `Todo \`${id}\` tidak ditemukan.`);
      return;
    }

    const filterArg = sub === 'list' ? ctx.command.args[1]?.toLowerCase() : sub;
    const status = filterArg === 'all' ? 'all' : filterArg === 'done' ? 'done' : 'active';
    const category =
      filterArg && filterArg !== 'all' && filterArg !== 'done' && filterArg !== 'active'
        ? filterArg
        : undefined;
    const items = await ctx.todoRepository.listByUser(userId, {
      status,
      ...(category ? { category } : {}),
    });

    if (items.length === 0) {
      await ctx.reply('Daftar todo kosong.');
      return;
    }

    const lines = [`*To-Do List* (${items.length})`, ''];
    for (const t of items.slice(0, 20)) {
      const check = t.isDone ? '✅' : '⬜';
      const due = t.dueAt ? ` | due ${getWibDateParts(new Date(t.dueAt)).dateStr}` : '';
      lines.push(`${check} \`${t.shortId}\` [${t.priority}/${t.category}] ${t.title}${due}`);
    }
    await ctx.reply(lines.join('\n'));
  },
};

const noteCommand: CommandHandler = {
  name: 'note',
  aliases: ['notes', 'qnote'],
  description: 'Private personal notes & quick notes (DM-only)',
  permission: 'public',
  cooldownMs: 2000,
  async execute(ctx) {
    if (ctx.message.isGroup) {
      await ctx.reply('Demi privasi, catatan pribadi (`!note` / `!qnote`) hanya dapat diakses melalui chat pribadi (DM).');
      return;
    }
    if (!ctx.noteRepository) {
      await ctx.reply('Note repository tidak tersedia.');
      return;
    }

    const userId = await ensureCallerUserId(ctx);
    if (ctx.command.name === 'qnote') {
      const content = ctx.command.rawArgs.trim();
      if (!content) {
        await ctx.reply(`Gunakan: ${ctx.command.prefix}qnote <isi catatan cepat>`);
        return;
      }
      const created = await ctx.noteRepository.createNote({
        shortId: randomUUID().slice(0, 6),
        userId,
        title: content.slice(0, 40),
        content: content.slice(0, 2000),
      });
      await ctx.reply(`Quick note disimpan (ID: \`${created.shortId}\`).`);
      return;
    }

    const sub = ctx.command.args[0]?.toLowerCase() ?? 'list';
    if (sub === 'add') {
      const raw = ctx.command.args.slice(1).join(' ').trim();
      const [rawTitle, ...contentParts] = raw.split('|');
      const title = (rawTitle ?? '').trim().slice(0, 120);
      const rawBody = contentParts.join('|').trim();
      if (!title || !rawBody) {
        await ctx.reply(`Gunakan: ${ctx.command.prefix}note add <judul> | <isi> [#tag]`);
        return;
      }
      const tags = Array.from(rawBody.matchAll(/#([a-z0-9_-]+)/gi)).map((m) => m[1]!.toLowerCase());
      const created = await ctx.noteRepository.createNote({
        shortId: randomUUID().slice(0, 6),
        userId,
        title,
        content: rawBody.slice(0, 2000),
        tags,
      });
      await ctx.reply(`Catatan disimpan (ID: \`${created.shortId}\`): *${created.title}*`);
      return;
    }

    if (sub === 'get') {
      const id = ctx.command.args[1]?.trim();
      if (!id) {
        await ctx.reply(`Gunakan: ${ctx.command.prefix}note get <id>`);
        return;
      }
      const note = await ctx.noteRepository.getByUser(userId, id);
      if (!note) {
        await ctx.reply(`Catatan \`${id}\` tidak ditemukan.`);
        return;
      }
      const tagLine = note.tags.length > 0 ? `\nTags: ${note.tags.map((t) => `#${t}`).join(' ')}` : '';
      await ctx.reply(`*${note.title}* (\`${note.shortId}\`)${note.isPinned ? ' 📌' : ''}\n\n${note.content}${tagLine}`);
      return;
    }

    if (sub === 'search') {
      const q = ctx.command.args.slice(1).join(' ').trim();
      if (!q) {
        await ctx.reply(`Gunakan: ${ctx.command.prefix}note search <kata>`);
        return;
      }
      const results = await ctx.noteRepository.searchByUser(userId, q);
      if (results.length === 0) {
        await ctx.reply(`Tidak ada catatan yang cocok dengan "${q}".`);
        return;
      }
      await ctx.reply(
        ['*Hasil Pencarian Catatan*', ...results.slice(0, 15).map((n) => `- \`${n.shortId}\` ${n.title}`)].join('\n'),
      );
      return;
    }

    if (sub === 'pin') {
      const id = ctx.command.args[1]?.trim();
      if (!id) {
        await ctx.reply(`Gunakan: ${ctx.command.prefix}note pin <id>`);
        return;
      }
      const updated = await ctx.noteRepository.togglePin(userId, id);
      await ctx.reply(
        updated
          ? `Catatan \`${updated.shortId}\` sekarang ${updated.isPinned ? 'di-pin 📌' : 'unpinned'}.`
          : `Catatan \`${id}\` tidak ditemukan.`,
      );
      return;
    }

    if (sub === 'del') {
      const id = ctx.command.args[1]?.trim();
      if (!id) {
        await ctx.reply(`Gunakan: ${ctx.command.prefix}note del <id>`);
        return;
      }
      const ok = await ctx.noteRepository.deleteByUser(userId, id);
      await ctx.reply(ok ? `Catatan \`${id}\` dihapus.` : `Catatan \`${id}\` tidak ditemukan.`);
      return;
    }

    const list = await ctx.noteRepository.listByUser(userId, 20);
    if (list.length === 0) {
      await ctx.reply('Anda belum memiliki catatan.');
      return;
    }
    const lines = ['*Catatan Pribadi*', ''];
    for (const n of list) {
      lines.push(`${n.isPinned ? '📌 ' : ''}\`${n.shortId}\` *${n.title}* — ${n.content.slice(0, 50)}`);
    }
    await ctx.reply(lines.join('\n'));
  },
};

const countdownCommand: CommandHandler = {
  name: 'countdown',
  aliases: ['cd'],
  description: 'Manage target countdowns in WIB (!countdown add YYYY-MM-DD [HH:MM] | Title)',
  permission: 'public',
  cooldownMs: 2000,
  async execute(ctx) {
    if (!ctx.countdownRepository) {
      await ctx.reply('Countdown repository tidak tersedia.');
      return;
    }
    const userId = await ensureCallerUserId(ctx);
    const sub = ctx.command.args[0]?.toLowerCase() ?? 'list';

    if (sub === 'add') {
      const raw = ctx.command.args.slice(1).join(' ').trim();
      const [rawDate, ...titleParts] = raw.split('|');
      const title = titleParts.join('|').trim();
      if (!rawDate || !title) {
        await ctx.reply(`Gunakan: ${ctx.command.prefix}countdown add <YYYY-MM-DD [HH:MM]> | <judul>`);
        return;
      }
      try {
        const targetAt = parseWibDateTimeInput(rawDate);
        if (targetAt.getTime() <= Date.now()) {
          await ctx.reply('Waktu target countdown harus di masa depan.');
          return;
        }
        const created = await ctx.countdownRepository.createCountdown({
          shortId: randomUUID().slice(0, 6),
          userId,
          chatId: ctx.message.chatId,
          title: title.slice(0, 120),
          targetAt,
        });
        const wib = getWibDateParts(targetAt);
        await ctx.reply(
          `Countdown dibuat (ID: \`${created.shortId}\`)\n- Target: ${wib.dateStr} ${wib.timeStr} WIB\n- Judul: ${created.title}`,
        );
      } catch (error) {
        await ctx.reply(error instanceof Error ? error.message : 'Format countdown tidak valid.');
      }
      return;
    }

    if (sub === 'del') {
      const id = ctx.command.args[1]?.trim();
      if (!id) {
        await ctx.reply(`Gunakan: ${ctx.command.prefix}countdown del <id>`);
        return;
      }
      const ok = await ctx.countdownRepository.deleteByUser(userId, id);
      await ctx.reply(ok ? `Countdown \`${id}\` dihapus.` : `Countdown \`${id}\` tidak ditemukan.`);
      return;
    }

    const list = await ctx.countdownRepository.listByUser(userId);
    if (list.length === 0) {
      await ctx.reply('Belum ada countdown.');
      return;
    }
    const nowMs = Date.now();
    const lines = ['*Countdowns*', ''];
    for (const c of list) {
      const diffMs = new Date(c.targetAt).getTime() - nowMs;
      const status =
        diffMs <= 0
          ? 'Tercapai'
          : `${Math.floor(diffMs / 86_400_000)}h ${Math.floor((diffMs % 86_400_000) / 3_600_000)}j`;
      lines.push(`- \`${c.shortId}\` *${c.title}* (${status})`);
    }
    await ctx.reply(lines.join('\n'));
  },
};

const pomoCommand: CommandHandler = {
  name: 'pomo',
  aliases: ['pomodoro'],
  description: 'Persistent Pomodoro timer (!pomo start [work=25] [break=5] [rounds=4] [label])',
  permission: 'public',
  cooldownMs: 3000,
  async execute(ctx) {
    if (!ctx.pomodoroRepository) {
      await ctx.reply('Pomodoro repository tidak tersedia.');
      return;
    }
    const userId = await ensureCallerUserId(ctx);
    const sub = ctx.command.args[0]?.toLowerCase() ?? 'status';

    if (sub === 'start') {
      const workMin = ctx.command.args[1] ? Number(ctx.command.args[1]) : 25;
      const breakMin = ctx.command.args[2] ? Number(ctx.command.args[2]) : 5;
      const rounds = ctx.command.args[3] ? Number(ctx.command.args[3]) : 4;
      const label = ctx.command.args.slice(4).join(' ').trim() || null;

      if (
        !Number.isInteger(workMin) ||
        workMin < 1 ||
        workMin > 120 ||
        !Number.isInteger(breakMin) ||
        breakMin < 1 ||
        breakMin > 60 ||
        !Number.isInteger(rounds) ||
        rounds < 1 ||
        rounds > 12
      ) {
        await ctx.reply('Parameter Pomodoro tidak valid (work 1-120m, break 1-60m, rounds 1-12).');
        return;
      }

      const phaseEndsAt = new Date(Date.now() + workMin * 60_000);
      const session = await ctx.pomodoroRepository.startSession({
        userId,
        chatId: ctx.message.chatId,
        label,
        workMinutes: workMin,
        breakMinutes: breakMin,
        roundsTotal: rounds,
        phaseEndsAt,
      });
      await ctx.reply(
        `Pomodoro dimulai!${session.label ? ` (${session.label})` : ''}\n- Kerja: ${workMin}m | Istirahat: ${breakMin}m | Ronde: 1/${rounds}`,
      );
      return;
    }

    if (sub === 'stop') {
      const stopped = await ctx.pomodoroRepository.stopActiveByUser(userId);
      await ctx.reply(stopped ? 'Sesi Pomodoro dihentikan.' : 'Tidak ada sesi Pomodoro aktif.');
      return;
    }

    const active = await ctx.pomodoroRepository.getActiveByUser(userId);
    if (!active) {
      await ctx.reply(`Tidak ada Pomodoro aktif. Mulai dengan \`${ctx.command.prefix}pomo start\`.`);
      return;
    }
    const remMin = Math.max(
      0,
      Math.ceil((new Date(active.phaseEndsAt).getTime() - Date.now()) / 60_000),
    );
    await ctx.reply(
      `*Pomodoro Status*${active.label ? ` (${active.label})` : ''}\n- Fase: *${active.phase}*\n- Ronde selesai: ${active.roundsDone}/${active.roundsTotal}\n- Sisa waktu: ~${remMin} menit`,
    );
  },
};

const briefingCommand: CommandHandler = {
  name: 'briefing',
  description: 'Configure or preview your daily WIB briefing (DM-only)',
  permission: 'public',
  cooldownMs: 3000,
  async execute(ctx) {
    if (ctx.message.isGroup) {
      await ctx.reply('Demi privasi, `!briefing` hanya dapat dijalankan melalui chat pribadi (DM).');
      return;
    }
    if (!ctx.dailyBriefingRepository || !ctx.todoRepository || !ctx.scheduledTaskRepository || !ctx.countdownRepository) {
      await ctx.reply('Briefing repository tidak tersedia.');
      return;
    }

    const userId = await ensureCallerUserId(ctx);
    const sub = ctx.command.args[0]?.toLowerCase() ?? 'status';

    if (sub === 'on') {
      const timeArg = ctx.command.args[1]?.trim() ?? '07:00';
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(timeArg)) {
        await ctx.reply('Format jam WIB harus HH:MM (contoh: 07:00).');
        return;
      }
      const city = ctx.command.args.slice(2).join(' ').trim() || null;
      const updated = await ctx.dailyBriefingRepository.upsertSettings(userId, {
        chatId: ctx.message.chatId,
        enabled: true,
        sendTimeWib: timeArg,
        includeWeatherCity: city,
      });
      await ctx.reply(
        `Daily briefing *ON* setiap ${updated.sendTimeWib} WIB${updated.includeWeatherCity ? ` (cuaca: ${updated.includeWeatherCity})` : ''}.`,
      );
      return;
    }

    if (sub === 'off') {
      await ctx.dailyBriefingRepository.upsertSettings(userId, {
        chatId: ctx.message.chatId,
        enabled: false,
      });
      await ctx.reply('Daily briefing sekarang *OFF*.');
      return;
    }

    if (sub === 'now') {
      const cfg = await ctx.dailyBriefingRepository.getByUser(userId);
      const text = await buildDailyBriefingText(userId, {
        todos: ctx.todoRepository,
        scheduledTasks: ctx.scheduledTaskRepository,
        countdowns: ctx.countdownRepository,
        weatherCity: cfg?.includeWeatherCity ?? null,
      });
      await ctx.reply(text);
      return;
    }

    const current = await ctx.dailyBriefingRepository.getByUser(userId);
    await ctx.reply(
      [
        '*Daily Briefing Settings*',
        `- Status: *${current?.enabled ? 'ON' : 'OFF'}*`,
        `- Jam Kirim (WIB): ${current?.sendTimeWib ?? '07:00'}`,
        `- Kota Cuaca: ${current?.includeWeatherCity ?? '_tidak diset_'}`,
        `- Terakhir Terkirim: ${current?.lastSentDate ?? '_belum pernah_'}`,
      ].join('\n'),
    );
  },
};

const bookmarkCommand: CommandHandler = {
  name: 'bookmark',
  aliases: ['bm', 'bookmarks'],
  description: 'Manage your personal URL bookmarks (add, list, del)',
  permission: 'public',
  cooldownMs: 2000,
  async execute(ctx) {
    if (!ctx.bookmarkRepository) {
      await ctx.reply('Bookmark repository tidak tersedia.');
      return;
    }
    const userId = await ensureCallerUserId(ctx);
    const sub = ctx.command.args[0]?.toLowerCase() ?? 'list';

    if (sub === 'add') {
      const raw = ctx.command.args.slice(1).join(' ').trim();
      const [rawUrl, ...titleParts] = raw.split('|');
      const rawTitle = titleParts.join('|').trim();
      if (!rawUrl || !rawTitle) {
        await ctx.reply(`Gunakan: ${ctx.command.prefix}bookmark add <https://url> | <judul> [#tag]`);
        return;
      }
      try {
        const safeUrl = validateBookmarkUrl(rawUrl);
        const tags = Array.from(rawTitle.matchAll(/#([a-z0-9_-]+)/gi)).map((m) =>
          m[1]!.toLowerCase(),
        );
        const created = await ctx.bookmarkRepository.createBookmark({
          shortId: randomUUID().slice(0, 6),
          userId,
          title: rawTitle.slice(0, 120),
          url: safeUrl,
          tags,
        });
        await ctx.reply(`Bookmark disimpan (ID: \`${created.shortId}\`): *${created.title}*`);
      } catch (error) {
        await ctx.reply(error instanceof Error ? error.message : 'URL bookmark tidak valid.');
      }
      return;
    }

    if (sub === 'del') {
      const id = ctx.command.args[1]?.trim();
      if (!id) {
        await ctx.reply(`Gunakan: ${ctx.command.prefix}bookmark del <id>`);
        return;
      }
      const ok = await ctx.bookmarkRepository.deleteByUser(userId, id);
      await ctx.reply(ok ? `Bookmark \`${id}\` dihapus.` : `Bookmark \`${id}\` tidak ditemukan.`);
      return;
    }

    const query = sub === 'list' ? ctx.command.args.slice(1).join(' ').trim() : ctx.command.rawArgs.trim();
    const list = await ctx.bookmarkRepository.listByUser(userId, query || undefined);
    if (list.length === 0) {
      await ctx.reply('Daftar bookmark kosong.');
      return;
    }
    const lines = [`*Bookmarks* (${list.length})`, ''];
    for (const b of list.slice(0, 20)) {
      lines.push(`- \`${b.shortId}\` *${b.title}*\n  ${b.url}`);
    }
    await ctx.reply(lines.join('\n'));
  },
};

export const productivityPlugin: Plugin = {
  name: 'productivity',
  version: '1.0.0',
  description: 'Recurring reminders, to-do list, private notes, countdowns, Pomodoro, daily briefing, and bookmarks',
  defaultEnabled: true,
  defaultConfig: {},
  commands: [
    rremindCommand,
    rlistCommand,
    rpauseCommand,
    rresumeCommand,
    rdelCommand,
    todoCommand,
    noteCommand,
    countdownCommand,
    pomoCommand,
    briefingCommand,
    bookmarkCommand,
  ],
};

export default productivityPlugin;
