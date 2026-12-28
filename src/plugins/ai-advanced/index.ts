import {
  CODE_SUBMODES,
  runCodingAssistant,
  runModelComparison,
  runMultiAgentDiscussion,
  runSecondOpinion,
  type CodeSubmode,
} from '../../core/ai-advanced.js';
import type { CommandContext, CommandHandler, Plugin } from '../../core/types.js';
import { redactSecrets } from '../../utils/log-buffer.js';
import { trackJob } from '../../utils/runtime-metrics.js';

function checkMultiQuota(ctx: CommandContext): boolean {
  const tracker = ctx.aiMultiQuotaTracker ?? ctx.aiQuotaTracker;
  if (!tracker) return true;
  return tracker.checkAndConsume(ctx.message.senderId, ctx.isOwner).allowed;
}

const codeCommand: CommandHandler = {
  name: 'code',
  description: 'Coding assistant (!code [explain|review|debug|refactor|write] <code/prompt>)',
  permission: 'public',
  cooldownMs: 3000,
  slow: true,
  async execute(ctx) {
    if (!ctx.aiRouter || !ctx.aiRouter.isEnabled()) {
      await ctx.reply('AI is currently disabled or not configured.');
      return;
    }

    const first = ctx.command.args[0]?.toLowerCase() ?? '';
    const isSubmode = (CODE_SUBMODES as readonly string[]).includes(first);
    const mode: CodeSubmode = isSubmode ? (first as CodeSubmode) : 'explain';
    const explicitInput = isSubmode ? ctx.command.args.slice(1).join(' ').trim() : ctx.command.rawArgs.trim();
    const input = explicitInput || ctx.message.quotedText?.trim() || '';

    if (!input) {
      await ctx.reply(
        `Gunakan: ${ctx.command.prefix}code [explain|review|debug|refactor|write] <kode/error/deskripsi> (atau reply pesan kode)`,
      );
      return;
    }

    if (!checkMultiQuota(ctx)) {
      await ctx.reply('Batas kuota AI lanjutan per jam Anda telah tercapai.');
      return;
    }

    try {
      const res = await trackJob('ai', () =>
        runCodingAssistant(ctx.aiRouter!, {
          mode,
          input,
          logger: ctx.logger,
        }),
      );
      await ctx.reply(`*Code (${mode})*\n${res.text}\n\n_[${res.provider}/${res.model}]_`);
    } catch (error) {
      await ctx.reply(
        `Gagal memproses Coding Assistant: ${redactSecrets(error instanceof Error ? error.message : String(error))}`,
      );
    }
  },
};

const debateCommand: CommandHandler = {
  name: 'debate',
  aliases: ['discuss'],
  description: 'Multi-agent discussion (!debate [--rounds 1|2] <topic>)',
  permission: 'public',
  cooldownMs: 5000,
  slow: true,
  async execute(ctx) {
    if (!ctx.aiRouter || !ctx.aiRouter.isEnabled()) {
      await ctx.reply('AI is currently disabled or not configured.');
      return;
    }

    const args = [...ctx.command.args];
    let rounds = 1;
    const rIdx = args.findIndex((a) => a.toLowerCase() === '--rounds');
    if (rIdx !== -1 && args[rIdx + 1]) {
      const parsed = Number(args[rIdx + 1]);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 2) {
        await ctx.reply('Jumlah ronde `--rounds` hanya boleh `1` atau `2`.');
        return;
      }
      rounds = parsed;
      args.splice(rIdx, 2);
    }

    const topic = args.join(' ').trim() || ctx.message.quotedText?.trim() || '';
    if (!topic) {
      await ctx.reply(`Gunakan: ${ctx.command.prefix}debate [--rounds 1|2] <topik>`);
      return;
    }

    if (!checkMultiQuota(ctx)) {
      await ctx.reply('Batas kuota AI lanjutan per jam Anda telah tercapai.');
      return;
    }

    try {
      const res = await trackJob('ai', () =>
        runMultiAgentDiscussion(ctx.aiRouter!, {
          topic,
          rounds,
          logger: ctx.logger,
        }),
      );
      const lines = [`*Multi-Agent Discussion (${rounds} ronde)*`, ''];
      for (const turn of res.turns) {
        lines.push(`*[R${turn.round}] ${turn.agent}:*`, turn.text, '');
      }
      lines.push('*Sintesis Moderator:*', res.synthesis, '', `_[${res.provider}/${res.model}]_`);
      await ctx.reply(lines.join('\n'));
    } catch (error) {
      await ctx.reply(
        `Gagal menjalankan diskusi multi-agent: ${redactSecrets(error instanceof Error ? error.message : String(error))}`,
      );
    }
  },
};

const compareCommand: CommandHandler = {
  name: 'compare',
  description: 'Compare 2-3 allowlisted AI models side-by-side (!compare [--models m1,m2] <prompt>)',
  permission: 'public',
  cooldownMs: 5000,
  slow: true,
  async execute(ctx) {
    if (!ctx.aiRouter || !ctx.aiRouter.isEnabled()) {
      await ctx.reply('AI is currently disabled or not configured.');
      return;
    }

    const args = [...ctx.command.args];
    let modelSpecs: string[] | undefined;
    const mIdx = args.findIndex((a) => a.toLowerCase() === '--models');
    if (mIdx !== -1 && args[mIdx + 1]) {
      modelSpecs = args[mIdx + 1]!
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      args.splice(mIdx, 2);
    }

    const prompt = args.join(' ').trim() || ctx.message.quotedText?.trim() || '';
    if (!prompt) {
      await ctx.reply(`Gunakan: ${ctx.command.prefix}compare [--models provider1:m1,provider2:m2] <prompt>`);
      return;
    }

    if (!checkMultiQuota(ctx)) {
      await ctx.reply('Batas kuota AI lanjutan per jam Anda telah tercapai.');
      return;
    }

    try {
      const res = await trackJob('ai', () =>
        runModelComparison(ctx.aiRouter!, {
          prompt,
          ...(modelSpecs ? { modelSpecs } : {}),
          logger: ctx.logger,
        }),
      );

      if (res.insufficientModels) {
        await ctx.reply(
          `Perbandingan membutuhkan minimal 2 model unik yang aktif. Saat ini hanya tersedia: ${res.availableTargets.join(', ') || 'none'}.`,
        );
        return;
      }

      const lines = ['*Model Comparison*', ''];
      for (const entry of res.entries) {
        if (entry.ok) {
          lines.push(`*${entry.target}* (${entry.latencyMs}ms):`, entry.text ?? '', '');
        } else {
          lines.push(`*${entry.target}* (${entry.latencyMs}ms) — Gagal:`, `_${entry.error}_`, '');
        }
      }
      await ctx.reply(lines.join('\n').trim());
    } catch (error) {
      await ctx.reply(
        `Gagal membandingkan model: ${redactSecrets(error instanceof Error ? error.message : String(error))}`,
      );
    }
  },
};

const opinionCommand: CommandHandler = {
  name: 'opinion',
  aliases: ['second'],
  description: 'Get a critical second opinion using an alternate model (!opinion [context] or reply)',
  permission: 'public',
  cooldownMs: 4000,
  slow: true,
  async execute(ctx) {
    if (!ctx.aiRouter || !ctx.aiRouter.isEnabled()) {
      await ctx.reply('AI is currently disabled or not configured.');
      return;
    }

    const quoted = ctx.message.quotedText?.trim() ?? '';
    const rawArgs = ctx.command.rawArgs.trim();
    const content = quoted || rawArgs;
    if (!content) {
      await ctx.reply(`Gunakan: ${ctx.command.prefix}opinion <teks/argumen> atau reply pesan jawaban AI.`);
      return;
    }

    if (!checkMultiQuota(ctx)) {
      await ctx.reply('Batas kuota AI lanjutan per jam Anda telah tercapai.');
      return;
    }

    try {
      const res = await trackJob('ai', () =>
        runSecondOpinion(ctx.aiRouter!, {
          content,
          ...(quoted && rawArgs ? { question: rawArgs } : {}),
          logger: ctx.logger,
        }),
      );
      const note = res.sameModelFallback
        ? '\n_Catatan: Hanya 1 provider/model aktif saat ini, sehingga ulasan kritis dijalankan dengan model yang sama._'
        : '';
      await ctx.reply(`*Second Opinion*${note}\n\n${res.text}\n\n_[${res.provider}/${res.model}]_`);
    } catch (error) {
      await ctx.reply(
        `Gagal mengambil second opinion: ${redactSecrets(error instanceof Error ? error.message : String(error))}`,
      );
    }
  },
};

export const aiAdvancedPlugin: Plugin = {
  name: 'ai-advanced',
  version: '1.0.0',
  description: 'Coding Assistant, Multi-Agent Discussion, Model Comparison, and Second Opinion',
  defaultEnabled: true,
  defaultConfig: {},
  commands: [codeCommand, debateCommand, compareCommand, opinionCommand],
};

export default aiAdvancedPlugin;
