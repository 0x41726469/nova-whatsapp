import { randomUUID } from 'node:crypto';
import { isValidWibHoursRange } from '../../core/automation-engine.js';
import type {
  RuleMatchMode,
  TriggerActionType,
  TriggerMatchMode,
} from '../../core/repositories.js';
import type { CommandContext, CommandHandler, Plugin } from '../../core/types.js';
import {
  getWibDateParts,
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

async function isGroupAdminOrOwner(ctx: CommandContext): Promise<boolean> {
  if (ctx.isOwner) return true;
  if (!ctx.message.isGroup) return true;
  if (!ctx.gateway.getGroupInfo) return false;

  const info = await ctx.gateway.getGroupInfo(ctx.message.chatId);
  if (!info) return false;

  const candidates = new Set<string>();
  const add = (val: string | null | undefined) => {
    if (!val) return;
    candidates.add(val.trim());
    const local = val.split('@')[0]?.split(':')[0]?.trim();
    if (local) candidates.add(local);
  };
  add(ctx.message.senderId);
  add(ctx.message.senderPhoneNumber);
  add(ctx.message.senderLid);

  return info.participants.some((p) => {
    if (p.admin !== 'admin' && p.admin !== 'superadmin') return false;
    const pLocal = p.id.split('@')[0]?.split(':')[0]?.trim();
    const pnLocal = p.phoneNumber?.split('@')[0]?.split(':')[0]?.trim();
    return (
      candidates.has(p.id) ||
      (pLocal ? candidates.has(pLocal) : false) ||
      (pnLocal ? candidates.has(pnLocal) : false)
    );
  });
}

export function normalizeTargetChatJid(rawTarget: string, currentChatId: string): string {
  const t = rawTarget.trim();
  if (t.toLowerCase() === 'here') {
    return currentChatId;
  }
  if (t === 'status@broadcast') {
    throw new Error('Target tidak boleh status@broadcast.');
  }
  if (/^\d{7,15}$/.test(t)) {
    return `${t}@s.whatsapp.net`;
  }
  if (/^\d{7,15}@s\.whatsapp\.net$/.test(t) || /^[\d-]+@g\.us$/.test(t) || /^\d{10,22}@lid$/.test(t)) {
    return t;
  }
  throw new Error('Format target JID tidak valid (gunakan `here`, nomor HP `628xxx`, atau JID grup `@g.us`).');
}

const scheduleCommand: CommandHandler = {
  name: 'schedule',
  description: 'Schedule messages (!schedule <here|jid> <YYYY-MM-DD HH:MM|durasi> | <pesan> [--repeat <rule>])',
  permission: 'public',
  cooldownMs: 3000,
  async execute(ctx) {
    if (!ctx.scheduledTaskRepository) {
      await ctx.reply('Scheduled task repository tidak tersedia.');
      return;
    }

    const userId = await ensureCallerUserId(ctx);
    const sub = ctx.command.args[0]?.toLowerCase();

    if (!sub || sub === 'list') {
      const list = await ctx.scheduledTaskRepository.listActiveByUser(userId);
      const msgs = list.filter((t) => t.taskType === 'scheduled_message');
      if (msgs.length === 0) {
        await ctx.reply('Belum ada scheduled message aktif.');
        return;
      }
      const lines = ['*Scheduled Messages*', ''];
      for (const m of msgs) {
        const wib = getWibDateParts(new Date(m.runAt));
        const text = typeof m.payload.message === 'string' ? m.payload.message.slice(0, 40) : '-';
        const state = m.isPaused ? 'PAUSED' : m.recurrenceRule ? `REPEAT:${m.recurrenceRule}` : 'ONCE';
        lines.push(`- \`${m.id.slice(0, 8)}\` [${state}] -> \`${m.chatId}\` @ ${wib.dateStr} ${wib.timeStr} WIB: ${text}`);
      }
      await ctx.reply(lines.join('\n'));
      return;
    }

    if (sub === 'pause' || sub === 'resume' || sub === 'del') {
      const id = ctx.command.args[1]?.trim();
      if (!id) {
        await ctx.reply(`Gunakan: ${ctx.command.prefix}schedule ${sub} <id>`);
        return;
      }
      if (sub === 'del') {
        const ok = await ctx.scheduledTaskRepository.cancelByUser(id, userId);
        await ctx.reply(ok ? `Scheduled message \`${id}\` dihapus.` : `ID \`${id}\` tidak ditemukan.`);
        return;
      }
      const ok = await ctx.scheduledTaskRepository.setRecurringPaused(id, userId, sub === 'pause');
      await ctx.reply(
        ok
          ? `Scheduled message \`${id}\` ${sub === 'pause' ? 'dijeda' : 'dilanjutkan'}.`
          : `Recurring scheduled message \`${id}\` tidak ditemukan.`,
      );
      return;
    }

    // Create scheduled message: !schedule <target|here> <when> | <message> [--repeat <rule>]
    const raw = ctx.command.rawArgs.trim();
    const pipeIdx = raw.indexOf('|');
    if (pipeIdx < 0) {
      await ctx.reply(
        `Gunakan: ${ctx.command.prefix}schedule <here|jid> <YYYY-MM-DD HH:MM|durasi> | <pesan> [--repeat <rule>]`,
      );
      return;
    }

    const leftTokens = raw.slice(0, pipeIdx).trim().split(/\s+/);
    let rightPart = raw.slice(pipeIdx + 1).trim();

    let recurrenceRule: string | null = null;
    const repMatch = /(?:^|\s)--repeat\s+(\S+)(?=\s|$)/i.exec(rightPart);
    if (repMatch) {
      try {
        recurrenceRule = normalizeRecurrenceRule(repMatch[1]!);
      } catch (err) {
        await ctx.reply(err instanceof Error ? err.message : 'Aturan repeat tidak valid.');
        return;
      }
      rightPart = rightPart.replace(repMatch[0], ' ').trim();
    }

    const rawTarget = leftTokens[0];
    const rawWhen = leftTokens.slice(1).join(' ').trim();
    if (!rawTarget || !rawWhen || !rightPart) {
      await ctx.reply(
        `Gunakan: ${ctx.command.prefix}schedule <here|jid> <YYYY-MM-DD HH:MM|durasi> | <pesan> [--repeat <rule>]`,
      );
      return;
    }

    let targetChatId: string;
    try {
      targetChatId = normalizeTargetChatJid(rawTarget, ctx.message.chatId);
    } catch (err) {
      await ctx.reply(err instanceof Error ? err.message : 'Target tidak valid.');
      return;
    }

    if (targetChatId !== ctx.message.chatId && !ctx.isOwner) {
      await ctx.reply('Hanya Owner bot yang dapat menjadwalkan pesan ke chat atau grup lain.');
      return;
    }

    const activeCount = await ctx.scheduledTaskRepository.countActiveByUser(userId);
    const maxAllowed = ctx.isOwner ? 25 : MAX_ACTIVE_REMINDERS_PER_USER;
    if (activeCount >= maxAllowed) {
      await ctx.reply(`Batas maksimal ${maxAllowed} jadwal aktif tercapai.`);
      return;
    }

    let runAt: Date;
    try {
      if (/^\d{4}-\d{2}-\d{2}/.test(rawWhen)) {
        runAt = parseWibDateTimeInput(rawWhen);
      } else {
        const ms = parseReminderDurationMs(rawWhen);
        runAt = new Date(Date.now() + ms);
      }
    } catch (err) {
      await ctx.reply(err instanceof Error ? err.message : 'Waktu jadwal tidak valid.');
      return;
    }

    if (runAt.getTime() <= Date.now()) {
      await ctx.reply('Waktu jadwal harus di masa depan.');
      return;
    }

    const created = await ctx.scheduledTaskRepository.createTask({
      userId,
      chatId: targetChatId,
      taskType: 'scheduled_message',
      payload: { message: rightPart.slice(0, 2000) },
      runAt,
      recurrenceRule,
    });

    const wib = getWibDateParts(runAt);
    await ctx.reply(
      `Scheduled message dibuat! (ID: \`${created.id.slice(0, 8)}\`)\n- Target: \`${targetChatId}\`\n- Jadwal: ${wib.dateStr} ${wib.timeStr} WIB${recurrenceRule ? ` (\`${recurrenceRule}\`)` : ''}`,
    );
  },
};

const VALID_RULE_MODES: readonly RuleMatchMode[] = ['always', 'exact', 'contains', 'startswith', 'word'];
const VALID_TRIGGER_MODES: readonly TriggerMatchMode[] = ['exact', 'contains', 'startswith', 'word'];

const autoreplyCommand: CommandHandler = {
  name: 'autoreply',
  description: 'Manage opt-in auto-reply rules (!autoreply add|list|on|off|del)',
  permission: 'public',
  cooldownMs: 2500,
  async execute(ctx) {
    if (!ctx.autoReplyRuleRepository) {
      await ctx.reply('Auto-reply repository tidak tersedia.');
      return;
    }
    if (!(await isGroupAdminOrOwner(ctx))) {
      await ctx.reply('Hanya Admin grup atau Owner bot yang dapat mengelola auto-reply di grup.');
      return;
    }

    const userId = await ensureCallerUserId(ctx);
    const isGlobalFlag = ctx.command.args.some((a) => a.toLowerCase() === '--global');
    if (isGlobalFlag && !ctx.isOwner) {
      await ctx.reply('Hanya Owner bot yang dapat mengelola auto-reply `--global`.');
      return;
    }
    const scopeChatId = isGlobalFlag ? '__global__' : ctx.message.chatId;
    const cleanArgs = ctx.command.args.filter((a) => a.toLowerCase() !== '--global');
    const sub = cleanArgs[0]?.toLowerCase() ?? 'list';

    if (sub === 'add') {
      const raw = cleanArgs.slice(1).join(' ').trim();
      const pipeIdx = raw.indexOf('|');
      if (pipeIdx < 0) {
        await ctx.reply(
          `Gunakan: ${ctx.command.prefix}autoreply add <always|exact|contains|startswith|word> <trigger|*> | <balasan> [--cd 60] [--hours 22:00-07:00] [--global]`,
        );
        return;
      }

      const leftTokens = raw.slice(0, pipeIdx).trim().split(/\s+/);
      let rightPart = raw.slice(pipeIdx + 1).trim();

      let cooldownSec = 60;
      const cdMatch = /(?:^|\s)--cd\s+(\d+)(?=\s|$)/i.exec(rightPart);
      if (cdMatch) {
        cooldownSec = Number(cdMatch[1]);
        rightPart = rightPart.replace(cdMatch[0], ' ').trim();
      }
      if (!Number.isInteger(cooldownSec) || cooldownSec < 10 || cooldownSec > 86400) {
        await ctx.reply('Cooldown harus antara 10 sampai 86400 detik.');
        return;
      }

      let activeHoursWib: string | null = null;
      const hrMatch = /(?:^|\s)--hours\s+(\S+)(?=\s|$)/i.exec(rightPart);
      if (hrMatch) {
        if (!isValidWibHoursRange(hrMatch[1]!)) {
          await ctx.reply('Format `--hours` harus HH:MM-HH:MM (contoh: 22:00-07:00).');
          return;
        }
        activeHoursWib = hrMatch[1]!;
        rightPart = rightPart.replace(hrMatch[0], ' ').trim();
      }

      const mode = leftTokens[0]?.toLowerCase() as RuleMatchMode | undefined;
      if (!mode || !VALID_RULE_MODES.includes(mode)) {
        await ctx.reply(`Mode harus salah satu dari: ${VALID_RULE_MODES.join(', ')}.`);
        return;
      }

      const rawTrigger = leftTokens.slice(1).join(' ').trim();
      const triggerText = mode === 'always' || rawTrigger === '*' ? null : rawTrigger;
      if (mode !== 'always' && !triggerText) {
        await ctx.reply('Masukkan teks trigger atau gunakan mode `always`.');
        return;
      }
      if (!rightPart) {
        await ctx.reply('Teks balasan auto-reply tidak boleh kosong.');
        return;
      }

      const existing = await ctx.autoReplyRuleRepository.listByScope(scopeChatId);
      if (existing.length >= 15) {
        await ctx.reply('Batas maksimal 15 aturan auto-reply per chat/scope tercapai.');
        return;
      }

      const created = await ctx.autoReplyRuleRepository.createRule({
        shortId: randomUUID().slice(0, 6),
        scopeChatId,
        ownerUserId: userId,
        name: triggerText ? triggerText.slice(0, 30) : 'always-reply',
        matchMode: mode,
        triggerText: triggerText ? triggerText.slice(0, 120) : null,
        responseText: rightPart.slice(0, 1000),
        cooldownSec,
        activeHoursWib,
      });

      await ctx.reply(
        `Auto-reply ditambahkan (ID: \`${created.shortId}\`, scope: \`${scopeChatId}\`, cd: ${cooldownSec}s${activeHoursWib ? `, jam WIB: ${activeHoursWib}` : ''}).`,
      );
      return;
    }

    if (sub === 'on' || sub === 'off') {
      const id = cleanArgs[1]?.trim();
      if (!id) return;
      const ok = await ctx.autoReplyRuleRepository.setEnabled(scopeChatId, id, sub === 'on');
      await ctx.reply(ok ? `Auto-reply \`${id}\` sekarang *${sub.toUpperCase()}*.` : `Rule \`${id}\` tidak ditemukan.`);
      return;
    }

    if (sub === 'del') {
      const id = cleanArgs[1]?.trim();
      if (!id) return;
      const ok = await ctx.autoReplyRuleRepository.deleteRule(scopeChatId, id);
      await ctx.reply(ok ? `Auto-reply \`${id}\` dihapus.` : `Rule \`${id}\` tidak ditemukan.`);
      return;
    }

    const rules = await ctx.autoReplyRuleRepository.listByScope(scopeChatId);
    if (rules.length === 0) {
      await ctx.reply('Belum ada aturan auto-reply pada scope ini.');
      return;
    }
    const lines = [`*Auto-Reply Rules* (${scopeChatId})`, ''];
    for (const r of rules) {
      lines.push(
        `- \`${r.shortId}\` [${r.isEnabled ? 'ON' : 'OFF'}] (${r.matchMode}: ${r.triggerText ?? '*'}) cd:${r.cooldownSec}s${r.activeHoursWib ? ` [${r.activeHoursWib}]` : ''}`,
      );
    }
    await ctx.reply(lines.join('\n'));
  },
};

const triggerCommand: CommandHandler = {
  name: 'trigger',
  description: 'Manage chat keyword triggers (!trigger add|list|on|off|del)',
  permission: 'public',
  cooldownMs: 2500,
  async execute(ctx) {
    if (!ctx.keywordTriggerRepository) {
      await ctx.reply('Keyword trigger repository tidak tersedia.');
      return;
    }
    if (!(await isGroupAdminOrOwner(ctx))) {
      await ctx.reply('Hanya Admin grup atau Owner bot yang dapat mengelola trigger di grup.');
      return;
    }

    const userId = await ensureCallerUserId(ctx);
    const sub = ctx.command.args[0]?.toLowerCase() ?? 'list';

    if (sub === 'add') {
      const raw = ctx.command.args.slice(1).join(' ').trim();
      const pipeIdx = raw.indexOf('|');
      if (pipeIdx < 0) {
        await ctx.reply(
          `Gunakan: ${ctx.command.prefix}trigger add <exact|contains|startswith|word> <kata> | <reply|react|alias> <isi> [--cd 30]`,
        );
        return;
      }

      const leftTokens = raw.slice(0, pipeIdx).trim().split(/\s+/);
      let rightPart = raw.slice(pipeIdx + 1).trim();

      let cooldownSec = 30;
      const cdMatch = /(?:^|\s)--cd\s+(\d+)(?=\s|$)/i.exec(rightPart);
      if (cdMatch) {
        cooldownSec = Number(cdMatch[1]);
        rightPart = rightPart.replace(cdMatch[0], ' ').trim();
      }
      if (!Number.isInteger(cooldownSec) || cooldownSec < 10 || cooldownSec > 86400) {
        await ctx.reply('Cooldown trigger harus antara 10 sampai 86400 detik.');
        return;
      }

      const mode = leftTokens[0]?.toLowerCase() as TriggerMatchMode | undefined;
      const keyword = leftTokens.slice(1).join(' ').trim();
      if (!mode || !VALID_TRIGGER_MODES.includes(mode) || !keyword) {
        await ctx.reply(`Gunakan mode (${VALID_TRIGGER_MODES.join(', ')}) dan kata kunci yang valid.`);
        return;
      }

      const rightTokens = rightPart.split(/\s+/);
      const actionType = rightTokens[0]?.toLowerCase() as TriggerActionType | undefined;
      const actionValue = rightTokens.slice(1).join(' ').trim();
      if (
        !actionType ||
        (actionType !== 'reply' && actionType !== 'react' && actionType !== 'alias') ||
        !actionValue
      ) {
        await ctx.reply('Aksi trigger harus `reply <teks>`, `react <emoji>`, atau `alias <!command>`.');
        return;
      }

      if (actionType === 'alias') {
        if (!actionValue.startsWith(ctx.command.prefix)) {
          await ctx.reply(`Aksi \`alias\` harus diawali prefix \`${ctx.command.prefix}\`.`);
          return;
        }
        const cmdName = actionValue.slice(ctx.command.prefix.length).split(/\s+/)[0]?.toLowerCase();
        if (cmdName === 'trigger' || cmdName === 'autoreply') {
          await ctx.reply('Alias trigger tidak boleh memanggil `!trigger` atau `!autoreply`.');
          return;
        }
      }

      const existing = await ctx.keywordTriggerRepository.listByChat(ctx.message.chatId);
      if (existing.length >= 20) {
        await ctx.reply('Batas maksimal 20 keyword trigger per chat tercapai.');
        return;
      }

      const created = await ctx.keywordTriggerRepository.createTrigger({
        shortId: randomUUID().slice(0, 6),
        chatId: ctx.message.chatId,
        createdBy: userId,
        keyword: keyword.slice(0, 100),
        matchMode: mode,
        actionType,
        actionValue: actionValue.slice(0, 500),
        cooldownSec,
      });

      await ctx.reply(
        `Keyword trigger ditambahkan (ID: \`${created.shortId}\`, mode: ${mode}, aksi: ${actionType}, cd: ${cooldownSec}s).`,
      );
      return;
    }

    if (sub === 'on' || sub === 'off') {
      const id = ctx.command.args[1]?.trim();
      if (!id) return;
      const ok = await ctx.keywordTriggerRepository.setEnabled(ctx.message.chatId, id, sub === 'on');
      await ctx.reply(ok ? `Trigger \`${id}\` sekarang *${sub.toUpperCase()}*.` : `Trigger \`${id}\` tidak ditemukan.`);
      return;
    }

    if (sub === 'del') {
      const id = ctx.command.args[1]?.trim();
      if (!id) return;
      const ok = await ctx.keywordTriggerRepository.deleteTrigger(ctx.message.chatId, id);
      await ctx.reply(ok ? `Trigger \`${id}\` dihapus.` : `Trigger \`${id}\` tidak ditemukan.`);
      return;
    }

    const triggers = await ctx.keywordTriggerRepository.listByChat(ctx.message.chatId);
    if (triggers.length === 0) {
      await ctx.reply('Belum ada keyword trigger di chat ini.');
      return;
    }
    const lines = ['*Keyword Triggers*', ''];
    for (const t of triggers) {
      lines.push(
        `- \`${t.shortId}\` [${t.isEnabled ? 'ON' : 'OFF'}] (${t.matchMode} "${t.keyword}") -> ${t.actionType} | hit:${t.triggerCount}`,
      );
    }
    await ctx.reply(lines.join('\n'));
  },
};

const afkCommand: CommandHandler = {
  name: 'afk',
  description: 'Set or clear your AFK status (!afk [alasan|off])',
  permission: 'public',
  cooldownMs: 2000,
  async execute(ctx) {
    if (!ctx.afkStatusRepository) {
      await ctx.reply('AFK repository tidak tersedia.');
      return;
    }
    const userId = await ensureCallerUserId(ctx);
    const arg = ctx.command.rawArgs.trim();
    if (arg.toLowerCase() === 'off') {
      await ctx.afkStatusRepository.setAfk(userId, false);
      await ctx.reply('Status AFK dimatikan.');
      return;
    }
    const reason = arg ? arg.slice(0, 200) : 'Sedang AFK';
    await ctx.afkStatusRepository.setAfk(userId, true, reason);
    await ctx.reply(`Status AFK aktif: *${reason}*`);
  },
};

export const automationPlugin: Plugin = {
  name: 'automation',
  version: '1.0.0',
  description: 'Scheduled messages, opt-in auto-reply rules, keyword triggers, and AFK status',
  defaultEnabled: true,
  defaultConfig: {},
  commands: [
    scheduleCommand,
    autoreplyCommand,
    triggerCommand,
    afkCommand,
  ],
};

export default automationPlugin;
