import { randomInt, randomUUID } from 'node:crypto';
import type { CommandContext, CommandHandler, Plugin } from '../../core/types.js';
import { getWibDateParts } from '../../core/wib-time.js';
import {
  deleteUserVaultFile,
  MAX_VAULT_FILE_BYTES,
  MAX_VAULT_FILES_PER_USER,
  MAX_VAULT_TOTAL_BYTES_PER_USER,
  readUserVaultFile,
  sanitizeDisplayName,
  USER_FILES_BASE_DIR,
  writeUserVaultFile,
} from '../../utils/user-file-vault.js';

const MAX_IDR_AMOUNT = 9_000_000_000_000;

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

export function parseIdrAmount(raw: string): number {
  const cleaned = raw.trim().toLowerCase().replace(/^rp\s*/i, '').replace(/\s+/g, '');
  if (!cleaned) {
    throw new Error('Nominal tidak boleh kosong.');
  }

  let multiplier = 1;
  let numPart = cleaned;
  if (numPart.endsWith('jt')) {
    multiplier = 1_000_000;
    numPart = numPart.slice(0, -2);
  } else if (numPart.endsWith('rb')) {
    multiplier = 1_000;
    numPart = numPart.slice(0, -2);
  } else if (numPart.endsWith('k')) {
    multiplier = 1_000;
    numPart = numPart.slice(0, -1);
  }

  if (!numPart || !/^[0-9.,]+$/.test(numPart)) {
    throw new Error(`Nominal "${raw}" tidak valid. Contoh: 50k, 50rb, 1.5jt, 25000`);
  }

  // Handle Indonesian thousand separators like 25.000 vs decimal 1.5jt
  let normalizedNumStr = numPart;
  if (multiplier > 1) {
    normalizedNumStr = numPart.replace(',', '.');
  } else if (/^\d{1,3}(\.\d{3})+$/.test(numPart)) {
    normalizedNumStr = numPart.replace(/\./g, '');
  } else if (/^\d{1,3}(,\d{3})+$/.test(numPart)) {
    normalizedNumStr = numPart.replace(/,/g, '');
  } else {
    normalizedNumStr = numPart.replace(/[.,]/g, '');
  }

  const base = Number(normalizedNumStr);
  if (!Number.isFinite(base) || base <= 0) {
    throw new Error('Nominal harus lebih besar dari 0.');
  }

  const amount = Math.round(base * multiplier);
  if (!Number.isSafeInteger(amount) || amount <= 0 || amount > MAX_IDR_AMOUNT) {
    throw new Error('Nominal di luar batas wajar (maksimal Rp9.000.000.000.000).');
  }
  return amount;
}

export function escapeCsvCell(value: string | number | null | undefined): string {
  const raw = value === null || value === undefined ? '' : String(value);
  const neutralized = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  if (/[",\n\r]/.test(neutralized)) {
    return `"${neutralized.replace(/"/g, '""')}"`;
  }
  return neutralized;
}

function addDaysYmd(ymd: string, deltaDays: number): string {
  const dt = new Date(`${ymd}T12:00:00+07:00`);
  dt.setUTCDate(dt.getUTCDate() + deltaDays);
  return getWibDateParts(dt).dateStr;
}

export function computeHabitStreaks(
  rawLogDates: readonly string[],
  todayWib: string,
): { currentStreak: number; longestStreak: number; weekCount: number; doneToday: boolean } {
  const uniqueSet = new Set(rawLogDates);
  const sortedAsc = Array.from(uniqueSet).sort();
  const doneToday = uniqueSet.has(todayWib);

  const weekStart = addDaysYmd(todayWib, -6);
  let weekCount = 0;
  for (const d of sortedAsc) {
    if (d >= weekStart && d <= todayWib) {
      weekCount += 1;
    }
  }

  let currentStreak = 0;
  let cursor = doneToday ? todayWib : addDaysYmd(todayWib, -1);
  while (uniqueSet.has(cursor)) {
    currentStreak += 1;
    cursor = addDaysYmd(cursor, -1);
  }

  let longestStreak = 0;
  let run = 0;
  let prev: string | null = null;
  for (const d of sortedAsc) {
    if (prev && addDaysYmd(prev, 1) === d) {
      run += 1;
    } else {
      run = 1;
    }
    if (run > longestStreak) {
      longestStreak = run;
    }
    prev = d;
  }

  return { currentStreak, longestStreak, weekCount, doneToday };
}

const UPPER = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const LOWER = 'abcdefghijklmnopqrstuvwxyz';
const DIGITS = '0123456789';
const SYMBOLS = '!@#$%^&*()-_=+[]{}:;,.?';

export function generatePassword(options: {
  length?: number;
  mode?: 'default' | 'nosymbol' | 'alnum' | 'pin';
}): string {
  const length = options.length ?? 16;
  if (!Number.isInteger(length) || length < 8 || length > 128) {
    throw new Error('Panjang password harus antara 8 sampai 128 karakter.');
  }

  const mode = options.mode ?? 'default';
  if (mode === 'pin') {
    let out = '';
    for (let i = 0; i < length; i++) {
      out += DIGITS[randomInt(DIGITS.length)]!;
    }
    return out;
  }

  const charset =
    mode === 'alnum' || mode === 'nosymbol'
      ? UPPER + LOWER + DIGITS
      : UPPER + LOWER + DIGITS + SYMBOLS;

  const chars: string[] = [
    UPPER[randomInt(UPPER.length)]!,
    LOWER[randomInt(LOWER.length)]!,
    DIGITS[randomInt(DIGITS.length)]!,
  ];
  if (mode === 'default') {
    chars.push(SYMBOLS[randomInt(SYMBOLS.length)]!);
  }

  while (chars.length < length) {
    chars.push(charset[randomInt(charset.length)]!);
  }

  // Fisher-Yates shuffle using crypto.randomInt
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    const tmp = chars[i]!;
    chars[i] = chars[j]!;
    chars[j] = tmp;
  }
  return chars.join('');
}

const PASSPHRASE_WORDS = [
  'alpha', 'amber', 'anchor', 'atlas', 'aurora', 'bamboo', 'beacon', 'breeze',
  'cactus', 'canyon', 'cedar', 'cipher', 'cloud', 'cobalt', 'comet', 'coral',
  'delta', 'drift', 'echo', 'ember', 'falcon', 'fjord', 'forest', 'frost',
  'galaxy', 'glacier', 'granite', 'harbor', 'horizon', 'indigo', 'island', 'ivory',
  'jasper', 'jungle', 'kelvin', 'kestrel', 'lagoon', 'lantern', 'lapis', 'lotus',
  'mango', 'marble', 'meadow', 'meteor', 'mirror', 'monsoon', 'nebula', 'nectar',
  'nomad', 'nova', 'oasis', 'obsidian', 'olive', 'onyx', 'orbit', 'orchid',
  'panda', 'pebble', 'pepper', 'phoenix', 'pine', 'planet', 'prism', 'pulse',
  'quartz', 'radar', 'raven', 'reef', 'ridge', 'river', 'rocket', 'saffron',
  'sage', 'saturn', 'scarlet', 'shadow', 'sierra', 'silver', 'solar', 'spark',
  'spruce', 'starlight', 'storm', 'summit', 'sunset', 'temple', 'thunder', 'tiger',
  'timber', 'topaz', 'tulip', 'tundra', 'velvet', 'vertex', 'violet', 'voyage',
  'walnut', 'wave', 'willow', 'winter', 'zenith', 'zephyr',
];

export function generatePassphrase(wordCount = 5, sep = '-'): string {
  if (!Number.isInteger(wordCount) || wordCount < 3 || wordCount > 12) {
    throw new Error('Jumlah kata passphrase harus antara 3 sampai 12.');
  }
  const safeSep = sep.slice(0, 3) || '-';
  const picked: string[] = [];
  for (let i = 0; i < wordCount; i++) {
    picked.push(PASSPHRASE_WORDS[randomInt(PASSPHRASE_WORDS.length)]!);
  }
  return picked.join(safeSep);
}

function formatIdr(amount: number): string {
  return `Rp${amount.toLocaleString('id-ID')}`;
}

const habitCommand: CommandHandler = {
  name: 'habit',
  description: 'Track daily habits & streaks (add, done, undo, list, del)',
  permission: 'public',
  cooldownMs: 2000,
  async execute(ctx) {
    if (!ctx.habitRepository) {
      await ctx.reply('Habit repository tidak tersedia.');
      return;
    }
    const userId = await ensureCallerUserId(ctx);
    const sub = ctx.command.args[0]?.toLowerCase() ?? 'list';
    const todayWib = getWibDateParts().dateStr;

    if (sub === 'add') {
      const rest = ctx.command.args.slice(1);
      if (rest.length === 0) {
        await ctx.reply(`Gunakan: ${ctx.command.prefix}habit add <nama> [target/minggu 1-7]`);
        return;
      }
      const last = rest[rest.length - 1]!;
      let targetPerWeek = 7;
      let name = rest.join(' ').trim();
      if (/^[1-7]$/.test(last) && rest.length > 1) {
        targetPerWeek = Number(last);
        name = rest.slice(0, -1).join(' ').trim();
      }
      const created = await ctx.habitRepository.createHabit({
        shortId: randomUUID().slice(0, 6),
        userId,
        name: name.slice(0, 80),
        targetPerWeek,
      });
      await ctx.reply(
        `Habit ditambahkan (ID: \`${created.shortId}\`): *${created.name}* (target ${created.targetPerWeek}x/minggu).`,
      );
      return;
    }

    if (sub === 'done') {
      const id = ctx.command.args[1]?.trim();
      if (!id) {
        await ctx.reply(`Gunakan: ${ctx.command.prefix}habit done <id>`);
        return;
      }
      const res = await ctx.habitRepository.logDone(userId, id, todayWib);
      if (!res) {
        await ctx.reply(`Habit \`${id}\` tidak ditemukan.`);
        return;
      }
      await ctx.reply(
        res.alreadyLogged
          ? `Habit *${res.habit.name}* sudah diceklis hari ini (${todayWib} WIB).`
          : `Habit *${res.habit.name}* selesai untuk hari ini (${todayWib} WIB)!`,
      );
      return;
    }

    if (sub === 'undo') {
      const id = ctx.command.args[1]?.trim();
      if (!id) {
        await ctx.reply(`Gunakan: ${ctx.command.prefix}habit undo <id>`);
        return;
      }
      const ok = await ctx.habitRepository.undoLog(userId, id, todayWib);
      await ctx.reply(ok ? `Log hari ini untuk \`${id}\` dibatalkan.` : `Tidak ada log hari ini untuk \`${id}\`.`);
      return;
    }

    if (sub === 'del') {
      const id = ctx.command.args[1]?.trim();
      if (!id) {
        await ctx.reply(`Gunakan: ${ctx.command.prefix}habit del <id>`);
        return;
      }
      const ok = await ctx.habitRepository.deleteByUser(userId, id);
      await ctx.reply(ok ? `Habit \`${id}\` dihapus.` : `Habit \`${id}\` tidak ditemukan.`);
      return;
    }

    const [habits, logs] = await Promise.all([
      ctx.habitRepository.listByUser(userId),
      ctx.habitRepository.listLogsByUser(userId),
    ]);
    if (habits.length === 0) {
      await ctx.reply(`Belum ada habit. Tambah dengan \`${ctx.command.prefix}habit add <nama>\`.`);
      return;
    }

    const logsByHabit = new Map<string, string[]>();
    for (const l of logs) {
      const arr = logsByHabit.get(l.habitId) ?? [];
      arr.push(l.logDate);
      logsByHabit.set(l.habitId, arr);
    }

    const lines = [`*Habit Tracker* (${todayWib} WIB)`, ''];
    for (const h of habits) {
      const stats = computeHabitStreaks(logsByHabit.get(h.id) ?? [], todayWib);
      const check = stats.doneToday ? '✅' : '⬜';
      lines.push(
        `${check} \`${h.shortId}\` *${h.name}* — Streak: ${stats.currentStreak}h (best ${stats.longestStreak}h) | 7h: ${stats.weekCount}/${h.targetPerWeek}`,
      );
    }
    await ctx.reply(lines.join('\n'));
  },
};

async function buildBudgetWarnings(
  ctx: CommandContext,
  userId: string,
  category: string,
  monthWib: string,
): Promise<string[]> {
  if (!ctx.expenseRepository) return [];
  const [budgets, txs] = await Promise.all([
    ctx.expenseRepository.listBudgets(userId),
    ctx.expenseRepository.listByUser(userId, { monthWib }),
  ]);
  const expensesOnly = txs.filter((t) => t.type === 'expense');
  const totalSpent = expensesOnly.reduce((a, t) => a + t.amountIdr, 0);
  const catSpent = expensesOnly
    .filter((t) => t.category === category)
    .reduce((a, t) => a + t.amountIdr, 0);

  const warnings: string[] = [];
  for (const b of budgets) {
    if (b.category === '__total__') {
      const pct = Math.round((totalSpent / b.monthlyLimitIdr) * 100);
      if (pct >= 100) {
        warnings.push(`⚠️ Budget TOTAL bulan ini terlampaui (${pct}%: ${formatIdr(totalSpent)} / ${formatIdr(b.monthlyLimitIdr)})`);
      } else if (pct >= 80) {
        warnings.push(`⚡ Budget TOTAL bulan ini sudah ${pct}% (${formatIdr(totalSpent)} / ${formatIdr(b.monthlyLimitIdr)})`);
      }
    } else if (b.category === category) {
      const pct = Math.round((catSpent / b.monthlyLimitIdr) * 100);
      if (pct >= 100) {
        warnings.push(`⚠️ Budget *${category}* terlampaui (${pct}%: ${formatIdr(catSpent)} / ${formatIdr(b.monthlyLimitIdr)})`);
      } else if (pct >= 80) {
        warnings.push(`⚡ Budget *${category}* sudah ${pct}% (${formatIdr(catSpent)} / ${formatIdr(b.monthlyLimitIdr)})`);
      }
    }
  }
  return warnings;
}

const expenseCommand: CommandHandler = {
  name: 'expense',
  aliases: ['spend'],
  description: 'Personal expense tracker & CSV export (DM-only)',
  permission: 'public',
  cooldownMs: 2000,
  async execute(ctx) {
    if (ctx.message.isGroup) {
      await ctx.reply('Demi privasi keuangan, `!expense` hanya dapat dijalankan melalui DM.');
      return;
    }
    if (!ctx.expenseRepository) {
      await ctx.reply('Expense repository tidak tersedia.');
      return;
    }

    const userId = await ensureCallerUserId(ctx);
    const todayWib = getWibDateParts().dateStr;
    const defaultMonth = todayWib.slice(0, 7);
    const sub = ctx.command.args[0]?.toLowerCase();

    if (!sub || sub === 'list') {
      const filterArg = sub === 'list' ? ctx.command.args[1]?.toLowerCase() : undefined;
      const txs = await ctx.expenseRepository.listByUser(
        userId,
        filterArg === 'today'
          ? { txDate: todayWib }
          : { monthWib: filterArg && /^\d{4}-\d{2}$/.test(filterArg) ? filterArg : defaultMonth },
      );
      if (txs.length === 0) {
        await ctx.reply('Belum ada transaksi pada periode ini.');
        return;
      }
      const lines = ['*Riwayat Transaksi*', ''];
      for (const tx of txs.slice(0, 20)) {
        const sign = tx.type === 'income' ? '+' : '-';
        const note = tx.note ? ` (${tx.note})` : '';
        lines.push(`- \`${tx.shortId}\` [${tx.txDate}] ${sign}${formatIdr(tx.amountIdr)} *${tx.category}*${note}`);
      }
      await ctx.reply(lines.join('\n'));
      return;
    }

    if (sub === 'summary') {
      const m = ctx.command.args[1];
      const monthWib = m && /^\d{4}-\d{2}$/.test(m) ? m : defaultMonth;
      const txs = await ctx.expenseRepository.listByUser(userId, { monthWib });
      let totalIn = 0;
      let totalOut = 0;
      const byCat = new Map<string, number>();
      for (const tx of txs) {
        if (tx.type === 'income') {
          totalIn += tx.amountIdr;
        } else {
          totalOut += tx.amountIdr;
          byCat.set(tx.category, (byCat.get(tx.category) ?? 0) + tx.amountIdr);
        }
      }
      const catLines = Array.from(byCat.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, 10)
        .map(([cat, amt]) => `- ${cat}: ${formatIdr(amt)}`);

      await ctx.reply(
        [
          `*Ringkasan Keuangan (${monthWib})*`,
          `- Pemasukan: ${formatIdr(totalIn)}`,
          `- Pengeluaran: ${formatIdr(totalOut)}`,
          `- Selisih: ${formatIdr(totalIn - totalOut)}`,
          ...(catLines.length > 0 ? ['', '*Per Kategori (Pengeluaran):*', ...catLines] : []),
        ].join('\n'),
      );
      return;
    }

    if (sub === 'del') {
      const id = ctx.command.args[1]?.trim();
      if (!id) {
        await ctx.reply(`Gunakan: ${ctx.command.prefix}expense del <id>`);
        return;
      }
      const ok = await ctx.expenseRepository.deleteByUser(userId, id);
      await ctx.reply(ok ? `Transaksi \`${id}\` dihapus.` : `Transaksi \`${id}\` tidak ditemukan.`);
      return;
    }

    if (sub === 'export') {
      const m = ctx.command.args[1];
      const monthWib = m && /^\d{4}-\d{2}$/.test(m) ? m : defaultMonth;
      const txs = await ctx.expenseRepository.listByUser(userId, { monthWib });
      if (txs.length === 0) {
        await ctx.reply('Tidak ada data transaksi untuk diexport.');
        return;
      }
      const csvRows = [
        'short_id,date,type,amount_idr,category,note',
        ...txs.map((t) =>
          [
            escapeCsvCell(t.shortId),
            escapeCsvCell(t.txDate),
            escapeCsvCell(t.type),
            escapeCsvCell(t.amountIdr),
            escapeCsvCell(t.category),
            escapeCsvCell(t.note ?? ''),
          ].join(','),
        ),
      ];
      const csvBuf = Buffer.from(csvRows.join('\n'), 'utf8');
      if (ctx.gateway.sendDocument) {
        await ctx.gateway.sendDocument(ctx.message.chatId, csvBuf, {
          mimetype: 'text/csv',
          fileName: `nova-expenses-${monthWib}.csv`,
          caption: `Export transaksi ${monthWib} (${txs.length} baris).`,
          replyToMessageId: ctx.message.id,
        });
      } else {
        await ctx.reply(csvBuf.toString('utf8'));
      }
      return;
    }

    // Add expense: !expense <nominal> <kategori> [catatan]
    const rawAmount = ctx.command.args[0]!;
    const category = ctx.command.args[1]?.trim().toLowerCase();
    if (!category) {
      await ctx.reply(`Gunakan: ${ctx.command.prefix}expense <nominal> <kategori> [catatan]`);
      return;
    }
    try {
      const amountIdr = parseIdrAmount(rawAmount);
      const note = ctx.command.args.slice(2).join(' ').trim() || null;
      const created = await ctx.expenseRepository.addTransaction({
        shortId: randomUUID().slice(0, 6),
        userId,
        type: 'expense',
        amountIdr,
        category: category.slice(0, 40),
        note: note ? note.slice(0, 200) : null,
        txDate: todayWib,
      });
      const warnings = await buildBudgetWarnings(ctx, userId, created.category, defaultMonth);
      await ctx.reply(
        [
          `Pengeluaran dicatat (ID: \`${created.shortId}\`): -${formatIdr(created.amountIdr)} (*${created.category}*)`,
          ...warnings,
        ].join('\n'),
      );
    } catch (error) {
      await ctx.reply(error instanceof Error ? error.message : 'Gagal mencatat pengeluaran.');
    }
  },
};

const incomeCommand: CommandHandler = {
  name: 'income',
  description: 'Record personal income (DM-only)',
  permission: 'public',
  cooldownMs: 2000,
  async execute(ctx) {
    if (ctx.message.isGroup) {
      await ctx.reply('Demi privasi keuangan, `!income` hanya dapat dijalankan melalui DM.');
      return;
    }
    if (!ctx.expenseRepository) {
      await ctx.reply('Expense repository tidak tersedia.');
      return;
    }
    const [rawAmount, rawCat, ...noteParts] = ctx.command.args;
    if (!rawAmount || !rawCat) {
      await ctx.reply(`Gunakan: ${ctx.command.prefix}income <nominal> <kategori> [catatan]`);
      return;
    }
    try {
      const userId = await ensureCallerUserId(ctx);
      const amountIdr = parseIdrAmount(rawAmount);
      const created = await ctx.expenseRepository.addTransaction({
        shortId: randomUUID().slice(0, 6),
        userId,
        type: 'income',
        amountIdr,
        category: rawCat.trim().toLowerCase().slice(0, 40),
        note: noteParts.join(' ').trim().slice(0, 200) || null,
        txDate: getWibDateParts().dateStr,
      });
      await ctx.reply(
        `Pemasukan dicatat (ID: \`${created.shortId}\`): +${formatIdr(created.amountIdr)} (*${created.category}*)`,
      );
    } catch (error) {
      await ctx.reply(error instanceof Error ? error.message : 'Gagal mencatat pemasukan.');
    }
  },
};

const budgetCommand: CommandHandler = {
  name: 'budget',
  description: 'Manage monthly IDR budgets (DM-only)',
  permission: 'public',
  cooldownMs: 2000,
  async execute(ctx) {
    if (ctx.message.isGroup) {
      await ctx.reply('Demi privasi keuangan, `!budget` hanya dapat dijalankan melalui DM.');
      return;
    }
    if (!ctx.expenseRepository) {
      await ctx.reply('Budget repository tidak tersedia.');
      return;
    }
    const userId = await ensureCallerUserId(ctx);
    const sub = ctx.command.args[0]?.toLowerCase() ?? 'status';

    if (sub === 'set') {
      const rawAmount = ctx.command.args[1];
      if (!rawAmount) {
        await ctx.reply(`Gunakan: ${ctx.command.prefix}budget set <nominal> [kategori]`);
        return;
      }
      try {
        const limitIdr = parseIdrAmount(rawAmount);
        const category = ctx.command.args[2]?.trim().toLowerCase().slice(0, 40) || '__total__';
        await ctx.expenseRepository.setBudget(userId, category, limitIdr);
        await ctx.reply(
          `Budget bulanan *${category === '__total__' ? 'TOTAL' : category}* diset ke ${formatIdr(limitIdr)}.`,
        );
      } catch (error) {
        await ctx.reply(error instanceof Error ? error.message : 'Nominal budget tidak valid.');
      }
      return;
    }

    if (sub === 'del') {
      const category = ctx.command.args[1]?.trim().toLowerCase() || '__total__';
      const ok = await ctx.expenseRepository.deleteBudget(userId, category);
      await ctx.reply(ok ? `Budget *${category}* dihapus.` : `Budget *${category}* tidak ditemukan.`);
      return;
    }

    const monthWib = getWibDateParts().dateStr.slice(0, 7);
    const [budgets, txs] = await Promise.all([
      ctx.expenseRepository.listBudgets(userId),
      ctx.expenseRepository.listByUser(userId, { monthWib }),
    ]);
    if (budgets.length === 0) {
      await ctx.reply(`Belum ada budget. Set dengan \`${ctx.command.prefix}budget set <nominal> [kategori]\`.`);
      return;
    }
    const expenses = txs.filter((t) => t.type === 'expense');
    const totalSpent = expenses.reduce((a, t) => a + t.amountIdr, 0);
    const lines = [`*Status Budget (${monthWib})*`, ''];
    for (const b of budgets) {
      const spent =
        b.category === '__total__'
          ? totalSpent
          : expenses.filter((t) => t.category === b.category).reduce((a, t) => a + t.amountIdr, 0);
      const pct = Math.round((spent / b.monthlyLimitIdr) * 100);
      const label = b.category === '__total__' ? 'TOTAL' : b.category;
      lines.push(`- *${label}*: ${formatIdr(spent)} / ${formatIdr(b.monthlyLimitIdr)} (${pct}%)`);
    }
    await ctx.reply(lines.join('\n'));
  },
};

const journalCommand: CommandHandler = {
  name: 'journal',
  description: 'Private personal journal & CSV export (DM-only)',
  permission: 'public',
  cooldownMs: 2000,
  async execute(ctx) {
    if (ctx.message.isGroup) {
      await ctx.reply('Demi privasi, `!journal` hanya dapat dijalankan melalui DM.');
      return;
    }
    if (!ctx.journalRepository) {
      await ctx.reply('Journal repository tidak tersedia.');
      return;
    }
    const userId = await ensureCallerUserId(ctx);
    const sub = ctx.command.args[0]?.toLowerCase() ?? 'list';

    if (sub === 'add') {
      let working = ctx.command.args.slice(1).join(' ').trim();
      let mood: string | null = null;
      const moodMatch = /(?:^|\s)--mood\s+(\S+)(?=\s|$)/i.exec(working);
      if (moodMatch) {
        mood = moodMatch[1]!.slice(0, 30);
        working = working.replace(moodMatch[0], ' ');
      }
      const tags = Array.from(working.matchAll(/#([a-z0-9_-]+)/gi)).map((m) => m[1]!.toLowerCase());
      const content = working.replace(/\s+/g, ' ').trim();
      if (!content) {
        await ctx.reply(`Gunakan: ${ctx.command.prefix}journal add <isi> [--mood kata] [#tag]`);
        return;
      }
      const created = await ctx.journalRepository.createEntry({
        shortId: randomUUID().slice(0, 6),
        userId,
        entryDate: getWibDateParts().dateStr,
        mood,
        content: content.slice(0, 3000),
        tags,
      });
      await ctx.reply(`Jurnal disimpan (ID: \`${created.shortId}\`, ${created.entryDate}).`);
      return;
    }

    if (sub === 'get') {
      const id = ctx.command.args[1]?.trim();
      if (!id) {
        await ctx.reply(`Gunakan: ${ctx.command.prefix}journal get <id>`);
        return;
      }
      const entry = await ctx.journalRepository.getByUser(userId, id);
      if (!entry) {
        await ctx.reply(`Entri jurnal \`${id}\` tidak ditemukan.`);
        return;
      }
      await ctx.reply(
        `*Journal ${entry.entryDate}* (\`${entry.shortId}\`)${entry.mood ? ` | Mood: ${entry.mood}` : ''}\n\n${entry.content}`,
      );
      return;
    }

    if (sub === 'search') {
      const q = ctx.command.args.slice(1).join(' ').trim();
      if (!q) {
        await ctx.reply(`Gunakan: ${ctx.command.prefix}journal search <kata>`);
        return;
      }
      const found = await ctx.journalRepository.searchByUser(userId, q);
      if (found.length === 0) {
        await ctx.reply(`Tidak ada entri jurnal cocok dengan "${q}".`);
        return;
      }
      await ctx.reply(
        ['*Hasil Pencarian Jurnal*', ...found.slice(0, 15).map((j) => `- \`${j.shortId}\` [${j.entryDate}] ${j.content.slice(0, 50)}`)].join('\n'),
      );
      return;
    }

    if (sub === 'del') {
      const id = ctx.command.args[1]?.trim();
      if (!id) {
        await ctx.reply(`Gunakan: ${ctx.command.prefix}journal del <id>`);
        return;
      }
      const ok = await ctx.journalRepository.deleteByUser(userId, id);
      await ctx.reply(ok ? `Entri jurnal \`${id}\` dihapus.` : `Entri jurnal \`${id}\` tidak ditemukan.`);
      return;
    }

    if (sub === 'export') {
      const m = ctx.command.args[1];
      const monthWib = m && /^\d{4}-\d{2}$/.test(m) ? m : undefined;
      const entries = await ctx.journalRepository.listByUser(userId, monthWib);
      if (entries.length === 0) {
        await ctx.reply('Tidak ada entri jurnal untuk diexport.');
        return;
      }
      const csvRows = [
        'short_id,entry_date,mood,tags,content',
        ...entries.map((j) =>
          [
            escapeCsvCell(j.shortId),
            escapeCsvCell(j.entryDate),
            escapeCsvCell(j.mood ?? ''),
            escapeCsvCell(j.tags.join(' ')),
            escapeCsvCell(j.content),
          ].join(','),
        ),
      ];
      const csvBuf = Buffer.from(csvRows.join('\n'), 'utf8');
      if (ctx.gateway.sendDocument) {
        await ctx.gateway.sendDocument(ctx.message.chatId, csvBuf, {
          mimetype: 'text/csv',
          fileName: `nova-journal-${monthWib ?? 'all'}.csv`,
          caption: `Export jurnal (${entries.length} entri).`,
          replyToMessageId: ctx.message.id,
        });
      } else {
        await ctx.reply(csvBuf.toString('utf8'));
      }
      return;
    }

    const monthArg = sub === 'list' ? ctx.command.args[1] : undefined;
    const list = await ctx.journalRepository.listByUser(
      userId,
      monthArg && /^\d{4}-\d{2}$/.test(monthArg) ? monthArg : undefined,
    );
    if (list.length === 0) {
      await ctx.reply('Belum ada entri jurnal.');
      return;
    }
    const lines = ['*Personal Journal*', ''];
    for (const j of list.slice(0, 15)) {
      const mood = j.mood ? ` (${j.mood})` : '';
      lines.push(`- \`${j.shortId}\` [${j.entryDate}]${mood} ${j.content.slice(0, 50)}`);
    }
    await ctx.reply(lines.join('\n'));
  },
};

const clipCommand: CommandHandler = {
  name: 'clip',
  description: 'Personal clipboard snippets (DM-only)',
  permission: 'public',
  cooldownMs: 2000,
  async execute(ctx) {
    if (ctx.message.isGroup) {
      await ctx.reply('Demi privasi, `!clip` hanya dapat dijalankan melalui DM.');
      return;
    }
    if (!ctx.clipboardRepository) {
      await ctx.reply('Clipboard repository tidak tersedia.');
      return;
    }
    const userId = await ensureCallerUserId(ctx);
    const sub = ctx.command.args[0]?.toLowerCase() ?? 'list';

    if (sub === 'save') {
      const raw = ctx.command.args.slice(1).join(' ').trim();
      let label: string | null = null;
      let content = raw;
      if (raw.includes('|')) {
        const [lbl, ...rest] = raw.split('|');
        label = lbl!.trim().slice(0, 60) || null;
        content = rest.join('|').trim();
      }
      if (!content && ctx.message.quotedText) {
        content = ctx.message.quotedText;
        if (!label && raw) {
          label = raw.slice(0, 60);
        }
      }
      if (!content) {
        await ctx.reply(`Gunakan: ${ctx.command.prefix}clip save [label |] <teks> (atau reply pesan teks).`);
        return;
      }
      const saved = await ctx.clipboardRepository.saveClip({
        shortId: randomUUID().slice(0, 6),
        userId,
        label,
        content: content.slice(0, 4000),
      });
      await ctx.reply(
        `Tersimpan ke clipboard (ID: \`${saved.shortId}\`)${saved.label ? ` [${saved.label}]` : ''}.\n_Catatan: jangan simpan password atau API key sensitif di clipboard._`,
      );
      return;
    }

    if (sub === 'get') {
      const id = ctx.command.args[1]?.trim();
      if (!id) {
        await ctx.reply(`Gunakan: ${ctx.command.prefix}clip get <id>`);
        return;
      }
      const clip = await ctx.clipboardRepository.getByUser(userId, id);
      if (!clip) {
        await ctx.reply(`Clip \`${id}\` tidak ditemukan.`);
        return;
      }
      await ctx.reply(clip.content);
      return;
    }

    if (sub === 'pin') {
      const id = ctx.command.args[1]?.trim();
      if (!id) return;
      const updated = await ctx.clipboardRepository.togglePin(userId, id);
      await ctx.reply(updated ? `Clip \`${id}\` ${updated.isPinned ? 'di-pin 📌' : 'unpinned'}.` : `Clip \`${id}\` tidak ditemukan.`);
      return;
    }

    if (sub === 'del') {
      const id = ctx.command.args[1]?.trim();
      if (!id) return;
      const ok = await ctx.clipboardRepository.deleteByUser(userId, id);
      await ctx.reply(ok ? `Clip \`${id}\` dihapus.` : `Clip \`${id}\` tidak ditemukan.`);
      return;
    }

    if (sub === 'clear') {
      const removed = await ctx.clipboardRepository.clearByUser(userId);
      await ctx.reply(`Membersihkan ${removed} clip (clip yang di-pin tetap dipertahankan).`);
      return;
    }

    const list = await ctx.clipboardRepository.listByUser(userId);
    if (list.length === 0) {
      await ctx.reply('Clipboard kosong.');
      return;
    }
    const lines = ['*Clipboard*', ''];
    for (const c of list.slice(0, 20)) {
      lines.push(`${c.isPinned ? '📌 ' : ''}\`${c.shortId}\`${c.label ? ` [${c.label}]` : ''} ${c.content.slice(0, 45)}`);
    }
    await ctx.reply(lines.join('\n'));
  },
};

const passgenCommand: CommandHandler = {
  name: 'passgen',
  description: 'CSPRNG password generator (DM-only, never stored or logged)',
  permission: 'public',
  cooldownMs: 2000,
  async execute(ctx) {
    if (ctx.message.isGroup) {
      await ctx.reply('Demi keamanan, `!passgen` dilarang di grup. Jalankan melalui DM.');
      return;
    }
    const args = ctx.command.args;
    let length = 16;
    let mode: 'default' | 'nosymbol' | 'alnum' | 'pin' = 'default';
    for (const a of args) {
      const lower = a.toLowerCase();
      if (lower === '--no-symbol') mode = 'nosymbol';
      else if (lower === '--alnum') mode = 'alnum';
      else if (lower === '--pin') mode = 'pin';
      else if (/^\d+$/.test(a)) length = Number(a);
    }

    try {
      const pwd = generatePassword({ length, mode });
      await ctx.reply(pwd);
    } catch (error) {
      await ctx.reply(error instanceof Error ? error.message : 'Parameter passgen tidak valid.');
    }
  },
};

const passphraseCommand: CommandHandler = {
  name: 'passphrase',
  description: 'CSPRNG Diceware-style passphrase generator (DM-only, never stored)',
  permission: 'public',
  cooldownMs: 2000,
  async execute(ctx) {
    if (ctx.message.isGroup) {
      await ctx.reply('Demi keamanan, `!passphrase` dilarang di grup. Jalankan melalui DM.');
      return;
    }
    const args = ctx.command.args;
    let count = 5;
    let sep = '-';
    for (let i = 0; i < args.length; i++) {
      const a = args[i]!;
      if (a.toLowerCase() === '--sep' && args[i + 1]) {
        sep = args[i + 1]!;
        i += 1;
      } else if (/^\d+$/.test(a)) {
        count = Number(a);
      }
    }

    try {
      const phrase = generatePassphrase(count, sep);
      await ctx.reply(phrase);
    } catch (error) {
      await ctx.reply(error instanceof Error ? error.message : 'Parameter passphrase tidak valid.');
    }
  },
};

const fileCommand: CommandHandler = {
  name: 'file',
  aliases: ['files'],
  description: 'Personal sandboxed file manager (DM-only)',
  permission: 'public',
  cooldownMs: 3000,
  async execute(ctx) {
    if (ctx.message.isGroup) {
      await ctx.reply('Demi privasi, `!file` hanya dapat dijalankan melalui DM.');
      return;
    }
    if (!ctx.fileVaultRepository) {
      await ctx.reply('File vault repository tidak tersedia.');
      return;
    }

    const userId = await ensureCallerUserId(ctx);
    const sub = ctx.command.args[0]?.toLowerCase() ?? 'list';

    if (sub === 'save') {
      if (!ctx.message.downloadMedia) {
        await ctx.reply('Kirim atau reply dokumen/gambar/audio/video dengan perintah `!file save [tag]`.');
        return;
      }
      const quota = await ctx.fileVaultRepository.getQuotaSummary(userId);
      if (quota.count >= MAX_VAULT_FILES_PER_USER) {
        await ctx.reply(`Kuota jumlah file tercapai (maks ${MAX_VAULT_FILES_PER_USER} file).`);
        return;
      }

      const media = await ctx.message.downloadMedia();
      if (media.buffer.byteLength > MAX_VAULT_FILE_BYTES) {
        await ctx.reply('Ukuran file melebihi batas maksimal 10 MB.');
        return;
      }
      if (quota.totalBytes + media.buffer.byteLength > MAX_VAULT_TOTAL_BYTES_PER_USER) {
        await ctx.reply('Total kuota penyimpanan Anda (50 MB) tidak mencukupi.');
        return;
      }

      const ext = media.mimeType.split('/')[1]?.split(';')[0]?.replace(/[^a-z0-9]/gi, '') || 'bin';
      const displayName = sanitizeDisplayName(media.fileName, `file-${Date.now()}.${ext}`);
      const tag = ctx.command.args[1]?.trim().slice(0, 32) || null;
      const { storageName } = await writeUserVaultFile(USER_FILES_BASE_DIR, userId, media.buffer);

      try {
        const saved = await ctx.fileVaultRepository.createFile({
          shortId: randomUUID().slice(0, 6),
          userId,
          displayName,
          storageName,
          mimeType: media.mimeType,
          sizeBytes: media.buffer.byteLength,
          tag,
        });
        const kb = Math.max(1, Math.round(saved.sizeBytes / 1024));
        await ctx.reply(
          `File disimpan (ID: \`${saved.shortId}\`): *${saved.displayName}* (${kb} KB)${saved.tag ? ` [${saved.tag}]` : ''}.`,
        );
      } catch (err) {
        await deleteUserVaultFile(USER_FILES_BASE_DIR, userId, storageName).catch(() => {});
        throw err;
      }
      return;
    }

    if (sub === 'get') {
      const id = ctx.command.args[1]?.trim();
      if (!id) {
        await ctx.reply(`Gunakan: ${ctx.command.prefix}file get <id>`);
        return;
      }
      const file = await ctx.fileVaultRepository.getByUser(userId, id);
      if (!file) {
        await ctx.reply(`File \`${id}\` tidak ditemukan.`);
        return;
      }
      const buffer = await readUserVaultFile(USER_FILES_BASE_DIR, userId, file.storageName);
      if (ctx.gateway.sendDocument) {
        await ctx.gateway.sendDocument(ctx.message.chatId, buffer, {
          mimetype: file.mimeType,
          fileName: file.displayName,
          replyToMessageId: ctx.message.id,
        });
      } else {
        await ctx.reply(`File siap: ${file.displayName} (${file.sizeBytes} bytes).`);
      }
      return;
    }

    if (sub === 'del') {
      const id = ctx.command.args[1]?.trim();
      if (!id) {
        await ctx.reply(`Gunakan: ${ctx.command.prefix}file del <id>`);
        return;
      }
      const deleted = await ctx.fileVaultRepository.deleteByUser(userId, id);
      if (!deleted) {
        await ctx.reply(`File \`${id}\` tidak ditemukan.`);
        return;
      }
      await deleteUserVaultFile(USER_FILES_BASE_DIR, userId, deleted.storageName);
      await ctx.reply(`File \`${deleted.shortId}\` (*${deleted.displayName}*) dihapus dari vault & disk.`);
      return;
    }

    if (sub === 'quota') {
      const quota = await ctx.fileVaultRepository.getQuotaSummary(userId);
      const mbUsed = (quota.totalBytes / (1024 * 1024)).toFixed(2);
      await ctx.reply(
        `*File Vault Quota*\n- Jumlah File: ${quota.count} / ${MAX_VAULT_FILES_PER_USER}\n- Pemakaian: ${mbUsed} MB / 50.00 MB`,
      );
      return;
    }

    const tag = sub === 'list' ? ctx.command.args[1] : undefined;
    const files = await ctx.fileVaultRepository.listByUser(userId, tag);
    if (files.length === 0) {
      await ctx.reply('File vault kosong.');
      return;
    }
    const lines = [`*File Vault* (${files.length})`, ''];
    for (const f of files.slice(0, 20)) {
      const kb = Math.max(1, Math.round(f.sizeBytes / 1024));
      lines.push(`- \`${f.shortId}\` *${f.displayName}* (${kb} KB)${f.tag ? ` [${f.tag}]` : ''}`);
    }
    await ctx.reply(lines.join('\n'));
  },
};

export const personalVaultPlugin: Plugin = {
  name: 'personal-vault',
  version: '1.0.0',
  description: 'Habit tracker, expense & budget tracker, personal journal, clipboard, CSPRNG password generator, and sandboxed file manager',
  defaultEnabled: true,
  defaultConfig: {},
  commands: [
    habitCommand,
    expenseCommand,
    incomeCommand,
    budgetCommand,
    journalCommand,
    clipCommand,
    passgenCommand,
    passphraseCommand,
    fileCommand,
  ],
};

export default personalVaultPlugin;
