import { randomUUID } from 'node:crypto';
import { READ_ONLY_AGENT_TOOLS } from '../../core/agent-runner.js';
import type { WorkflowStepDef, WorkflowTriggerType } from '../../core/repositories.js';
import type { CommandContext, CommandHandler, Plugin } from '../../core/types.js';
import {
  MAX_WORKFLOWS_PER_USER,
  validateWorkflowSteps,
} from '../../core/workflow-engine.js';

async function ensureCallerUserId(ctx: CommandContext): Promise<string> {
  if (ctx.userId) return ctx.userId;
  if (!ctx.userRepository) {
    throw new Error('User storage tidak tersedia.');
  }
  const user = await ctx.userRepository.upsertMinimalUser({
    phoneNumber: ctx.message.senderPhoneNumber,
    lid: ctx.message.senderLid,
    displayName: ctx.message.senderName,
    role: ctx.isOwner ? 'owner' : 'user',
  });
  if (!user) throw new Error('Identitas user tidak dapat diselesaikan.');
  return user.id;
}

function parseStepToken(rawStep: string, prefix: string): WorkflowStepDef {
  const s = rawStep.trim();
  const lower = s.toLowerCase();
  if (lower.startsWith('send:')) {
    return { type: 'send_message', text: s.slice(5).trim() };
  }
  if (lower.startsWith('notify_owner:')) {
    return { type: 'notify_owner', text: s.slice('notify_owner:'.length).trim() };
  }
  if (lower.startsWith('todo:')) {
    return { type: 'create_todo', text: s.slice(5).trim() };
  }
  if (lower.startsWith('ai:') || lower.startsWith('summarize:')) {
    const prompt = s.slice(s.indexOf(':') + 1).trim();
    return { type: 'summarize_ai', prompt: prompt || 'Ringkas teks berikut:' };
  }
  const cmd = s.startsWith(prefix) ? s : `${prefix}${s}`;
  return { type: 'run_command', command: cmd };
}

const VALID_SMART_EVENTS: WorkflowTriggerType[] = [
  'price_below',
  'web_changed',
  'rss_new',
  'uptime_down',
  'schedule_wib',
  'keyword',
];

const workflowCommand: CommandHandler = {
  name: 'workflow',
  aliases: ['wf'],
  description: 'Manage workflow chains (!workflow add|list|run|confirm|on|off|log|del)',
  permission: 'public',
  cooldownMs: 2500,
  async execute(ctx) {
    if (!ctx.workflowRepository || !ctx.workflowEngine) {
      await ctx.reply('Workflow engine belum tersedia.');
      return;
    }
    const userId = await ensureCallerUserId(ctx);
    const sub = ctx.command.args[0]?.toLowerCase() ?? 'list';

    if (sub === 'add') {
      const raw = ctx.command.args.slice(1).join(' ').trim();
      const pipeIdx = raw.indexOf('|');
      if (pipeIdx < 0) {
        await ctx.reply(
          `Gunakan: ${ctx.command.prefix}workflow add <nama> | <step1> => <step2> ...\nContoh step: !weather Jakarta => ai: Ringkas => send: {{prev}}`,
        );
        return;
      }
      const name = raw.slice(0, pipeIdx).trim().slice(0, 60);
      const chainRaw = raw.slice(pipeIdx + 1).trim();
      if (!name || !chainRaw) {
        await ctx.reply('Nama dan langkah workflow tidak boleh kosong.');
        return;
      }

      const existing = await ctx.workflowRepository.listByUser(userId);
      if (existing.length >= MAX_WORKFLOWS_PER_USER) {
        await ctx.reply(`Batas maksimal ${MAX_WORKFLOWS_PER_USER} workflow per user tercapai.`);
        return;
      }

      try {
        const rawSteps = chainRaw.split('=>').map((part) => parseStepToken(part, ctx.command.prefix));
        const validated = validateWorkflowSteps(rawSteps, ctx.command.prefix);
        const created = await ctx.workflowRepository.createWorkflow({
          shortId: randomUUID().slice(0, 6),
          userId,
          chatId: ctx.message.chatId,
          name,
          triggerType: 'manual',
          steps: validated,
          status: 'active',
        });
        await ctx.reply(
          `Workflow *${created.name}* dibuat (ID: \`${created.shortId}\`, ${created.steps.length} step, status: *active*).`,
        );
      } catch (error) {
        await ctx.reply(`Gagal membuat workflow: ${error instanceof Error ? error.message : String(error)}`);
      }
      return;
    }

    if (sub === 'run') {
      const id = ctx.command.args[1]?.trim();
      if (!id) {
        await ctx.reply(`Gunakan: ${ctx.command.prefix}workflow run <id> [input]`);
        return;
      }
      const wf = await ctx.workflowRepository.getByUser(userId, id);
      if (!wf) {
        await ctx.reply(`Workflow \`${id}\` tidak ditemukan.`);
        return;
      }
      if (wf.status !== 'active') {
        await ctx.reply(
          `Workflow \`${wf.shortId}\` masih berstatus *${wf.status}*. Aktifkan dulu dengan \`${ctx.command.prefix}workflow confirm ${wf.shortId}\`.`,
        );
        return;
      }
      const input = ctx.command.args.slice(2).join(' ').trim();
      const result = await ctx.workflowEngine.executeWorkflow(wf, {
        userName: ctx.message.senderName ?? 'User',
        chatId: ctx.message.chatId,
        input,
        isOwner: ctx.isOwner,
        ...(ctx.executeWorkflowCommand ? { executeCommand: ctx.executeWorkflowCommand } : {}),
      });
      await ctx.reply(
        result.status === 'success'
          ? `*Workflow ${wf.name}* selesai (${result.stepsCount} step):\n${result.finalOutput}`
          : `*Workflow ${wf.name}* ${result.status}: ${result.finalOutput}`,
      );
      return;
    }

    if (sub === 'confirm' || sub === 'on' || sub === 'off') {
      const id = ctx.command.args[1]?.trim();
      if (!id) return;
      const nextStatus = sub === 'off' ? 'paused' : 'active';
      const ok = await ctx.workflowRepository.setStatus(userId, id, nextStatus);
      await ctx.reply(
        ok ? `Workflow \`${id}\` sekarang *${nextStatus.toUpperCase()}*.` : `Workflow \`${id}\` tidak ditemukan.`,
      );
      return;
    }

    if (sub === 'log') {
      const id = ctx.command.args[1]?.trim();
      if (!id) return;
      const wf = await ctx.workflowRepository.getByUser(userId, id);
      if (!wf) {
        await ctx.reply(`Workflow \`${id}\` tidak ditemukan.`);
        return;
      }
      const runs = await ctx.workflowRepository.listRuns(wf.id, userId, 5);
      if (runs.length === 0) {
        await ctx.reply(`Belum ada riwayat eksekusi untuk \`${wf.shortId}\`.`);
        return;
      }
      const lines = [`*Riwayat Workflow: ${wf.name}* (\`${wf.shortId}\`)`, ''];
      for (const r of runs) {
        lines.push(`- [${r.status.toUpperCase()}] ${r.startedAt}${r.errorMessage ? ` | Err: ${r.errorMessage}` : ''}`);
      }
      await ctx.reply(lines.join('\n'));
      return;
    }

    if (sub === 'del') {
      const id = ctx.command.args[1]?.trim();
      if (!id) return;
      const ok = await ctx.workflowRepository.deleteByUser(userId, id);
      await ctx.reply(ok ? `Workflow \`${id}\` dihapus.` : `Workflow \`${id}\` tidak ditemukan.`);
      return;
    }

    const list = await ctx.workflowRepository.listByUser(userId);
    if (list.length === 0) {
      await ctx.reply(`Belum ada workflow. Gunakan \`${ctx.command.prefix}workflow add <nama> | <step1> => <step2>\`.`);
      return;
    }
    const lines = ['*Workflows*', ''];
    for (const w of list) {
      lines.push(`- \`${w.shortId}\` [${w.status.toUpperCase()}] *${w.name}* (${w.triggerType}, ${w.steps.length} step, run:${w.runCount})`);
    }
    await ctx.reply(lines.join('\n'));
  },
};

const smartautoCommand: CommandHandler = {
  name: 'smartauto',
  description: 'Condition-based smart automation rules (!smartauto add|list|on|off|del)',
  permission: 'public',
  cooldownMs: 2500,
  async execute(ctx) {
    if (!ctx.workflowRepository) {
      await ctx.reply('Workflow repository tidak tersedia.');
      return;
    }
    const userId = await ensureCallerUserId(ctx);
    const sub = ctx.command.args[0]?.toLowerCase() ?? 'list';

    if (sub === 'add') {
      const raw = ctx.command.args.slice(1).join(' ').trim();
      const parts = raw.split('|').map((p) => p.trim());
      if (parts.length < 3) {
        await ctx.reply(
          `Gunakan: ${ctx.command.prefix}smartauto add <event> [filter] | <aksi: send|notify_owner|todo|cmd> | <isi>`,
        );
        return;
      }
      const eventTokens = parts[0]!.split(/\s+/);
      const triggerType = eventTokens[0]?.toLowerCase() as WorkflowTriggerType;
      const filter = eventTokens.slice(1).join(' ').trim();
      if (!VALID_SMART_EVENTS.includes(triggerType)) {
        await ctx.reply(`Event tidak valid. Pilih: ${VALID_SMART_EVENTS.join(', ')}`);
        return;
      }

      const actionTypeRaw = parts[1]!.toLowerCase();
      const actionContent = parts.slice(2).join('|').trim();
      let step: WorkflowStepDef;
      if (actionTypeRaw === 'send' || actionTypeRaw === 'send_message') {
        step = { type: 'send_message', text: actionContent };
      } else if (actionTypeRaw === 'notify_owner') {
        step = { type: 'notify_owner', text: actionContent };
      } else if (actionTypeRaw === 'todo' || actionTypeRaw === 'create_todo') {
        step = { type: 'create_todo', text: actionContent };
      } else if (actionTypeRaw === 'cmd' || actionTypeRaw === 'run_command') {
        step = { type: 'run_command', command: actionContent };
      } else {
        await ctx.reply('Aksi harus `send`, `notify_owner`, `todo`, atau `cmd`.');
        return;
      }

      try {
        const validated = validateWorkflowSteps([step], ctx.command.prefix);
        const created = await ctx.workflowRepository.createWorkflow({
          shortId: randomUUID().slice(0, 6),
          userId,
          chatId: ctx.message.chatId,
          name: `smart:${triggerType}${filter ? `:${filter}` : ''}`,
          triggerType,
          triggerConfig: filter ? { filter } : {},
          steps: validated,
          status: 'paused', // Default OFF / opt-in
        });
        await ctx.reply(
          `Smart Automation dibuat (ID: \`${created.shortId}\`, event: \`${triggerType}\`, status: *PAUSED*). Aktifkan dengan \`${ctx.command.prefix}smartauto on ${created.shortId}\`.`,
        );
      } catch (error) {
        await ctx.reply(`Gagal membuat Smart Automation: ${error instanceof Error ? error.message : String(error)}`);
      }
      return;
    }

    if (sub === 'on' || sub === 'off') {
      const id = ctx.command.args[1]?.trim();
      if (!id) return;
      const ok = await ctx.workflowRepository.setStatus(userId, id, sub === 'on' ? 'active' : 'paused');
      await ctx.reply(
        ok ? `Smart Automation \`${id}\` sekarang *${sub === 'on' ? 'ACTIVE' : 'PAUSED'}*.` : `Rule \`${id}\` tidak ditemukan.`,
      );
      return;
    }

    if (sub === 'del') {
      const id = ctx.command.args[1]?.trim();
      if (!id) return;
      const ok = await ctx.workflowRepository.deleteByUser(userId, id);
      await ctx.reply(ok ? `Smart Automation \`${id}\` dihapus.` : `Rule \`${id}\` tidak ditemukan.`);
      return;
    }

    const rules = (await ctx.workflowRepository.listByUser(userId)).filter((w) => w.triggerType !== 'manual');
    if (rules.length === 0) {
      await ctx.reply('Belum ada Smart Automation rule.');
      return;
    }
    const lines = ['*Smart Automation Rules*', ''];
    for (const r of rules) {
      lines.push(`- \`${r.shortId}\` [${r.status.toUpperCase()}] *${r.triggerType}* (filter: ${String(r.triggerConfig.filter ?? '*')})`);
    }
    await ctx.reply(lines.join('\n'));
  },
};

const agentCommand: CommandHandler = {
  name: 'agent',
  description: 'Owner-only Autonomous Read-Only AI Agent (!agent <goal> | tools | history)',
  permission: 'owner',
  ownerOnly: true,
  cooldownMs: 5000,
  async execute(ctx) {
    if (!ctx.agentRunner || !ctx.agentRunRepository) {
      await ctx.reply('Autonomous AI Agent belum aktif (pastikan AI_ENABLED=true).');
      return;
    }
    const userId = await ensureCallerUserId(ctx);
    const sub = ctx.command.args[0]?.toLowerCase();

    if (!sub) {
      await ctx.reply(`Gunakan: ${ctx.command.prefix}agent <tujuan> [--dry] [--max 3]\nAtau: ${ctx.command.prefix}agent tools | history`);
      return;
    }

    if (sub === 'tools') {
      await ctx.reply(`*Agent Read-Only Tool Allowlist:*\n${READ_ONLY_AGENT_TOOLS.map((t) => `- \`${t}\``).join('\n')}`);
      return;
    }

    if (sub === 'history') {
      const runs = await ctx.agentRunRepository.listByUser(userId, 5);
      if (runs.length === 0) {
        await ctx.reply('Belum ada riwayat eksekusi Agent.');
        return;
      }
      const lines = ['*Agent Run History*', ''];
      for (const r of runs) {
        lines.push(`- [${r.status}] (${r.stepsTaken} step) ${r.goal.slice(0, 80)}`);
      }
      await ctx.reply(lines.join('\n'));
      return;
    }

    const dryRun = ctx.command.args.some((a) => a.toLowerCase() === '--dry');
    let maxSteps = 5;
    let rawGoal = ctx.command.args.join(' ');
    const maxMatch = /(?:^|\s)--max\s+(\d+)(?=\s|$)/i.exec(rawGoal);
    if (maxMatch) {
      maxSteps = Math.max(1, Math.min(5, Number(maxMatch[1])));
      rawGoal = rawGoal.replace(maxMatch[0], ' ');
    }
    rawGoal = rawGoal.replace(/--dry/gi, ' ').trim();
    if (!rawGoal) {
      await ctx.reply('Tujuan agent tidak boleh kosong.');
      return;
    }

    const res = await ctx.agentRunner.run({
      userId,
      goal: rawGoal,
      maxSteps,
      dryRun,
    });

    const tracePreview = res.trace
      .map((t) => `${t.step}. ${t.action ? `[${t.action}]` : '[final]'} ${t.thought}`)
      .join('\n');

    await ctx.reply(
      [
        `*Agent (${res.status}, ${res.stepsTaken} step)*`,
        res.finalAnswer,
        ...(tracePreview ? ['', '*Trace:*', tracePreview] : []),
      ].join('\n'),
    );
  },
};

const wfbuildCommand: CommandHandler = {
  name: 'wfbuild',
  description: 'AI Workflow Builder (preview-first draft, confirm with !workflow confirm <id>)',
  permission: 'public',
  cooldownMs: 5000,
  async execute(ctx) {
    if (!ctx.workflowEngine || !ctx.workflowRepository || !ctx.aiRouter) {
      await ctx.reply('AI Workflow Builder membutuhkan AI_ENABLED=true.');
      return;
    }
    const description = ctx.command.args.join(' ').trim();
    if (!description) {
      await ctx.reply(`Gunakan: ${ctx.command.prefix}wfbuild <deskripsi workflow dalam bahasa natural>`);
      return;
    }
    const userId = await ensureCallerUserId(ctx);
    const existing = await ctx.workflowRepository.listByUser(userId);
    if (existing.length >= MAX_WORKFLOWS_PER_USER) {
      await ctx.reply(`Batas maksimal ${MAX_WORKFLOWS_PER_USER} workflow per user tercapai.`);
      return;
    }

    try {
      const draft = await ctx.workflowEngine.buildDraftFromNaturalLanguage(description, ctx.aiRouter);
      const created = await ctx.workflowRepository.createWorkflow({
        shortId: randomUUID().slice(0, 6),
        userId,
        chatId: ctx.message.chatId,
        name: draft.name,
        description: draft.description ?? null,
        triggerType: 'manual',
        steps: draft.steps,
        status: 'draft', // NEVER auto-activate
      });

      const stepsPreview = created.steps
        .map((s, idx) => `${idx + 1}. \`${s.type}\`: ${s.command ?? s.text ?? s.prompt ?? ''}`)
        .join('\n');

      await ctx.reply(
        [
          `*Draft Workflow Dibuat* (ID: \`${created.shortId}\`, status: *DRAFT*)`,
          `- Nama: *${created.name}*`,
          stepsPreview,
          '',
          `Periksa draft di atas, lalu aktifkan dengan: \`${ctx.command.prefix}workflow confirm ${created.shortId}\``,
        ].join('\n'),
      );
    } catch (error) {
      await ctx.reply(
        `Gagal menyusun draft workflow: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  },
};

export const workflowsAgentPlugin: Plugin = {
  name: 'workflows-agent',
  version: '1.0.0',
  description: 'Workflow chains, condition-based smart automation, autonomous AI agent, and AI workflow builder',
  defaultEnabled: true,
  defaultConfig: {},
  commands: [workflowCommand, smartautoCommand, agentCommand, wfbuildCommand],
  async init() {},
  async shutdown() {},
};

export default workflowsAgentPlugin;
