import { existsSync } from 'node:fs';
import { readdir, readFile, stat, statfs, writeFile } from 'node:fs/promises';
import os from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import type { CommandContext, CommandHandler, Plugin, PluginInfo } from '../../core/types.js';
import { globalLogBuffer, redactSecrets } from '../../utils/log-buffer.js';
import { isMediaBinaryAvailable } from '../../utils/media-runner.js';
import {
  bootedAt,
  getActiveJobCounts,
  getEventLoopLagP95Ms,
} from '../../utils/runtime-metrics.js';
import {
  createDbMetadataBackup,
  createEncryptedSessionBackup,
  listBackupFiles,
  MIN_BACKUP_PASSPHRASE_LENGTH,
} from '../../utils/session-backup.js';
import { resolveYtDlpBinary } from '../../utils/ytdlp-runner.js';

function formatDuration(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const d = Math.floor(totalSec / 86400);
  const h = Math.floor((totalSec % 86400) / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const parts: string[] = [];
  if (d > 0) parts.push(`${d}d`);
  if (h > 0) parts.push(`${h}h`);
  if (m > 0) parts.push(`${m}m`);
  parts.push(`${s}s`);
  return parts.join(' ');
}

function compareSemver(a: string, b: string): number {
  const pa = a.replace(/^v/i, '').split('.').map((n) => Number(n) || 0);
  const pb = b.replace(/^v/i, '').split('.').map((n) => Number(n) || 0);
  for (let i = 0; i < 3; i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

async function getPathSizeBytes(targetPath: string): Promise<number> {
  const resolved = resolve(targetPath);
  if (!existsSync(resolved)) {
    return 0;
  }
  const st = await stat(resolved);
  if (st.isFile()) {
    let total = st.size;
    const parent = dirname(resolved);
    const base = basename(resolved);
    for (const suffix of ['-wal', '-shm']) {
      const sibling = join(parent, `${base}${suffix}`);
      if (existsSync(sibling)) {
        total += (await stat(sibling)).size;
      }
    }
    return total;
  }

  let total = 0;
  const entries = await readdir(resolved, { withFileTypes: true });
  for (const entry of entries) {
    const full = join(resolved, entry.name);
    if (entry.isDirectory()) {
      total += await getPathSizeBytes(full);
    } else if (entry.isFile()) {
      total += (await stat(full)).size;
    }
  }
  return total;
}

function formatMb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

async function ensureCallerUserId(ctx: CommandContext): Promise<string | null> {
  if (ctx.userId) {
    return ctx.userId;
  }
  if (!ctx.userRepository) {
    return null;
  }
  const user = await ctx.userRepository.upsertMinimalUser({
    phoneNumber: ctx.message.senderPhoneNumber,
    lid: ctx.message.senderLid,
    displayName: ctx.message.senderName,
    role: ctx.isOwner ? 'owner' : 'user',
  });
  return user?.id ?? null;
}

function formatPluginList(plugins: readonly PluginInfo[], prefix: string): string {
  if (plugins.length === 0) {
    return 'No plugins registered.';
  }

  const lines = ['*Registered Plugins*'];
  for (const plugin of plugins) {
    const cmds =
      plugin.commands.length > 0
        ? plugin.commands.map((c) => `${prefix}${c}`).join(', ')
        : 'none';
    const errorSuffix = plugin.lastError ? ` (error: ${plugin.lastError})` : '';
    lines.push(
      `- *${plugin.name}* v${plugin.version} [${plugin.state}]${errorSuffix}`,
      `  ${plugin.description}`,
      `  Commands: ${cmds}`,
    );
  }
  return lines.join('\n');
}

const pluginsListCommand: CommandHandler = {
  name: 'plugins',
  description: 'List all registered plugins and their status (owner only)',
  permission: 'owner',
  async execute(ctx) {
    if (!ctx.pluginController) {
      await ctx.reply('Plugin controller is not available.');
      return;
    }
    const plugins = ctx.pluginController.listPlugins();
    await ctx.reply(formatPluginList(plugins, ctx.command.prefix));
  },
};

const pluginManageCommand: CommandHandler = {
  name: 'plugin',
  description: 'Manage plugins at runtime: enable, disable, or list (owner only)',
  permission: 'owner',
  async execute(ctx) {
    if (!ctx.pluginController) {
      await ctx.reply('Plugin controller is not available.');
      return;
    }

    const [actionRaw, targetRaw] = ctx.command.args;
    const action = actionRaw?.toLowerCase();

    if (!action || action === 'list') {
      const plugins = ctx.pluginController.listPlugins();
      await ctx.reply(formatPluginList(plugins, ctx.command.prefix));
      return;
    }

    if (action !== 'enable' && action !== 'disable') {
      await ctx.reply(
        `Usage:\n- ${ctx.command.prefix}plugins\n- ${ctx.command.prefix}plugin enable <name>\n- ${ctx.command.prefix}plugin disable <name>`,
      );
      return;
    }

    if (!targetRaw) {
      await ctx.reply(`Please specify a plugin name: ${ctx.command.prefix}plugin ${action} <name>`);
      return;
    }

    const result =
      action === 'enable'
        ? await ctx.pluginController.enablePlugin(targetRaw)
        : await ctx.pluginController.disablePlugin(targetRaw);

    await ctx.reply(result.message);
  },
};

const runtimeCommand: CommandHandler = {
  name: 'runtime',
  aliases: ['uptime'],
  description: 'Show process/OS runtime, memory, CPU, and event loop lag (owner only)',
  permission: 'owner',
  async execute(ctx) {
    const mem = process.memoryUsage();
    const processUptime = formatDuration(Date.now() - bootedAt.getTime());
    const osUptime = formatDuration(os.uptime() * 1000);
    const nodeNote =
      compareSemver(process.version, '26.15.1') < 0
        ? ' ⚠️ (upgrade to >= v26.15.1 recommended for CVE-2026-143945)'
        : '';
    const load = os.loadavg().map((n) => n.toFixed(2)).join(', ');

    const lines = [
      '*Runtime Telemetry*',
      `- Process Uptime: ${processUptime}`,
      `- OS Uptime: ${osUptime}`,
      `- Node.js: ${process.version}${nodeNote}`,
      `- PID / Arch: ${process.pid} / ${process.platform}-${process.arch}`,
      `- RAM (RSS): ${formatMb(mem.rss)}`,
      `- Heap (Used / Total): ${formatMb(mem.heapUsed)} / ${formatMb(mem.heapTotal)}`,
      `- OS Free / Total RAM: ${formatMb(os.freemem())} / ${formatMb(os.totalmem())}`,
      `- CPU Cores / Load: ${os.cpus().length} / [${load}]`,
      `- Event Loop Lag (p95): ${getEventLoopLagP95Ms()} ms`,
    ];

    await ctx.reply(lines.join('\n'));
  },
};

const logsCommand: CommandHandler = {
  name: 'logs',
  description: 'View recent redacted logs from memory ring buffer (owner only)',
  permission: 'owner',
  async execute(ctx) {
    let count = 15;
    let levelFilter: 'info' | 'warn' | 'error' | undefined;

    for (const arg of ctx.command.args) {
      const lower = arg.toLowerCase();
      if (/^\d+$/.test(lower)) {
        count = Math.max(1, Math.min(30, Number(lower)));
      } else if (lower === 'info' || lower === 'warn' || lower === 'error') {
        levelFilter = lower;
      }
    }

    const entries = globalLogBuffer.getRecent(count, levelFilter);
    if (entries.length === 0) {
      await ctx.reply('No matching logs in ring buffer.');
      return;
    }

    const formatted = entries
      .map((e) => {
        const time = e.timestamp.slice(11, 19);
        const msg = redactSecrets(e.message).slice(0, 180);
        return `[${time}] ${e.level.toUpperCase()} (${e.scope}): ${msg}`;
      })
      .join('\n');

    const header = `*Recent Logs (${entries.length}${levelFilter ? ` | ${levelFilter}` : ''})*\n`;
    const body = formatted.length > 3500 ? `${formatted.slice(-3497)}...` : formatted;
    await ctx.reply(`${header}\`\`\`\n${body}\n\`\`\``);
  },
};

const statsCommand: CommandHandler = {
  name: 'stats',
  aliases: ['aistats'],
  description: 'Show AI & command usage statistics (today, 7d, 30d) (owner only)',
  permission: 'owner',
  async execute(ctx) {
    if (!ctx.usageLogRepository) {
      await ctx.reply('Usage log repository is unavailable.');
      return;
    }

    const rangeArg = (ctx.command.args[0] ?? '7d').toLowerCase();
    const now = new Date();
    let since: Date;
    let label: string;

    if (rangeArg === 'today') {
      since = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
      label = 'Today (UTC)';
    } else if (rangeArg === '30d') {
      since = new Date(now.getTime() - 30 * 86_400_000);
      label = 'Last 30 Days';
    } else {
      since = new Date(now.getTime() - 7 * 86_400_000);
      label = 'Last 7 Days';
    }

    const summary = await ctx.usageLogRepository.getSummary(since.toISOString());
    const errRate =
      summary.totalRequests > 0
        ? ((summary.errorCount / summary.totalRequests) * 100).toFixed(1)
        : '0.0';

    const lines = [
      `*Usage Stats (${label})*`,
      `- Total Requests: ${summary.totalRequests}`,
      `- Success / Errors: ${summary.successCount} / ${summary.errorCount} (${errRate}% error)`,
      `- Total AI Tokens: ${summary.totalTokens.toLocaleString()}`,
    ];

    if (summary.topModels.length > 0) {
      lines.push(
        '',
        '*Top AI Models*',
        ...summary.topModels.map((m) => `- ${m.model}: ${m.count}x`),
      );
    }
    if (summary.topCommands.length > 0) {
      lines.push(
        '',
        '*Top Commands*',
        ...summary.topCommands.map((c) => `- !${c.command}: ${c.count}x`),
      );
    }

    await ctx.reply(lines.join('\n'));
  },
};

let cachedHealthReport: { text: string; expiresAt: number } | null = null;

const healthCommand: CommandHandler = {
  name: 'health',
  aliases: ['apihealth'],
  description: 'Check system, database, AI, and media binary health (owner only)',
  permission: 'owner',
  async execute(ctx) {
    const isDeep = ctx.command.args.some((a) => a.toLowerCase() === '--deep');
    if (!isDeep && cachedHealthReport && cachedHealthReport.expiresAt > Date.now()) {
      await ctx.reply(`${cachedHealthReport.text}\n_(cached)_`);
      return;
    }

    const dbStart = Date.now();
    const dbState = ctx.getDatabaseStatus ? await ctx.getDatabaseStatus() : 'disabled';
    const dbLatency = Date.now() - dbStart;

    const aiProviders = ctx.aiRouter?.isEnabled()
      ? ctx.aiRouter.listConfiguredProviders()
      : [];
    let deepAiNote = '';
    if (isDeep && ctx.aiRouter?.isEnabled()) {
      const models = await ctx.aiRouter.listModels().catch(() => []);
      deepAiNote = ` (${models.length} models listed)`;
    }

    const hasFfmpeg = isMediaBinaryAvailable('ffmpeg');
    const hasFfprobe = isMediaBinaryAvailable('ffprobe');
    let hasYtDlp = false;
    try {
      resolveYtDlpBinary();
      hasYtDlp = true;
    } catch {
      hasYtDlp = false;
    }

    let hasChromium = false;
    try {
      const pw = await import('playwright');
      const exe = pw.chromium.executablePath();
      hasChromium = Boolean(exe && existsSync(exe));
    } catch {
      hasChromium = false;
    }

    const backupKeyReady =
      (process.env.SESSION_BACKUP_KEY ?? '').trim().length >= MIN_BACKUP_PASSPHRASE_LENGTH;

    const lines = [
      '*System Health Check*',
      `- WhatsApp Gateway: ${ctx.gateway.getStatus().connection}`,
      `- Supabase: ${dbState}${dbState === 'connected' ? ` (${dbLatency}ms)` : ''}`,
      `- AI Providers: ${aiProviders.length > 0 ? aiProviders.join(', ') : 'none/disabled'}${deepAiNote}`,
      `- ffmpeg / ffprobe: ${hasFfmpeg ? 'OK' : 'MISSING'} / ${hasFfprobe ? 'OK' : 'MISSING'}`,
      `- yt-dlp: ${hasYtDlp ? 'OK' : 'MISSING'}`,
      `- Playwright Chromium: ${hasChromium ? 'OK' : 'MISSING'}`,
      `- Session Backup Key: ${backupKeyReady ? 'ready' : 'unset/too short'}`,
    ];

    const reportText = lines.join('\n');
    cachedHealthReport = { text: reportText, expiresAt: Date.now() + 60_000 };
    await ctx.reply(reportText);
  },
};

const queueCommand: CommandHandler = {
  name: 'queue',
  description: 'Show active in-flight jobs, scheduled tasks, and uptime monitors (owner only)',
  permission: 'owner',
  async execute(ctx) {
    const jobs = getActiveJobCounts();
    const taskCounts = ctx.scheduledTaskRepository
      ? await ctx.scheduledTaskRepository.getStatusCounts()
      : null;
    const monitorCounts = ctx.uptimeMonitorRepository
      ? await ctx.uptimeMonitorRepository.getSummaryCounts()
      : null;

    const lines = [
      '*Queue & Job Monitor*',
      `- Active Jobs: ai=${jobs.ai}, media=${jobs.media}, dl=${jobs.downloader}, rmbg=${jobs.rmbg}, ss=${jobs.screenshot}`,
      taskCounts
        ? `- Scheduled Tasks: pending=${taskCounts.pending ?? 0}, processing=${taskCounts.processing ?? 0}, sent=${taskCounts.sent ?? 0}, failed=${taskCounts.failed ?? 0}`
        : '- Scheduled Tasks: unavailable',
      monitorCounts
        ? `- Uptime Monitors: active=${monitorCounts.active}/${monitorCounts.total}, down=${monitorCounts.down}`
        : '- Uptime Monitors: unavailable',
    ];

    await ctx.reply(lines.join('\n'));
  },
};

const storageCommand: CommandHandler = {
  name: 'storage',
  description: 'Show session, backup, disk free space, and DB row counts (owner only)',
  permission: 'owner',
  async execute(ctx) {
    const authPath = process.env.WA_AUTH_DB_PATH ?? './data/baileys-auth.db';
    const backupDir = process.env.BACKUP_DIR ?? './backups';

    const [authSize, backupSize, disk] = await Promise.all([
      getPathSizeBytes(authPath),
      getPathSizeBytes(backupDir),
      statfs('.').catch(() => null),
    ]);

    const lines = [
      '*Storage Overview*',
      `- Session Store (${authPath}): ${formatMb(authSize)}`,
      `- Backups (${backupDir}): ${formatMb(backupSize)}`,
    ];

    if (disk) {
      const freeGb = ((disk.bavail * disk.bsize) / 1024 ** 3).toFixed(2);
      const totalGb = ((disk.blocks * disk.bsize) / 1024 ** 3).toFixed(2);
      lines.push(`- Disk Free / Total: ${freeGb} GB / ${totalGb} GB`);
    }

    if (ctx.databaseHealth?.getTableRowCounts) {
      const counts = await ctx.databaseHealth.getTableRowCounts().catch(() => ({}));
      const entries = Object.entries(counts);
      if (entries.length > 0) {
        lines.push(
          '',
          '*Database Row Counts*',
          ...entries.map(([tbl, count]) => `- ${tbl}: ${count}`),
        );
      }
    }

    await ctx.reply(lines.join('\n'));
  },
};

const backupCommand: CommandHandler = {
  name: 'backup',
  description: 'Manage DB metadata & AES-256-GCM encrypted session backups (owner only)',
  permission: 'owner',
  async execute(ctx) {
    const backupDir = process.env.BACKUP_DIR ?? './backups';
    const maxKeep = Number(process.env.BACKUP_MAX_FILES ?? 5) || 5;
    const authPath = process.env.WA_AUTH_DB_PATH ?? './data/baileys-auth.db';
    const passphrase = process.env.SESSION_BACKUP_KEY ?? '';

    const argsLower = ctx.command.args.map((a) => a.toLowerCase());
    const target = argsLower.find((a) => a === 'db' || a === 'session');
    const wantSend = argsLower.includes('--send');

    if (!target) {
      const files = await listBackupFiles(backupDir);
      const keyReady = passphrase.trim().length >= MIN_BACKUP_PASSPHRASE_LENGTH;
      const lines = [
        '*Backup Manager*',
        `- SESSION_BACKUP_KEY: ${keyReady ? 'ready' : 'unset/too short (min 16 chars)'}`,
        `- Backup Dir: ${backupDir} (max ${maxKeep} per type)`,
        '',
        files.length > 0
          ? '*Recent Backups*\n' +
            files
              .slice(0, 8)
              .map((f) => `- ${f.name} (${(f.sizeBytes / 1024).toFixed(1)} KB)`)
              .join('\n')
          : '_No backup files found yet._',
        '',
        `Usage: ${ctx.command.prefix}backup <db|session> [--send]`,
      ];
      await ctx.reply(lines.join('\n'));
      return;
    }

    if (target === 'db') {
      const plugins = ctx.pluginController?.listPlugins() ?? [];
      const tasks = ctx.scheduledTaskRepository
        ? await ctx.scheduledTaskRepository.getStatusCounts().catch(() => ({}))
        : {};
      const monitors = ctx.uptimeMonitorRepository
        ? await ctx.uptimeMonitorRepository.getSummaryCounts().catch(() => ({}))
        : {};

      const created = await createDbMetadataBackup({
        backupDir,
        maxKeep,
        data: {
          plugins,
          scheduledTaskCounts: tasks,
          uptimeMonitorCounts: monitors,
        },
      });
      await ctx.reply(
        `DB metadata backup created: \`${created.fileName}\` (${(created.sizeBytes / 1024).toFixed(1)} KB).`,
      );
      return;
    }

    try {
      const created = await createEncryptedSessionBackup({
        authPath,
        backupDir,
        passphrase,
        maxKeep,
      });

      if (wantSend) {
        if (ctx.message.isGroup) {
          await ctx.reply(
            `Encrypted session backup saved locally (\`${created.fileName}\`), but sending session backups to group chats is blocked for security.`,
          );
          return;
        }
        if (ctx.gateway.sendDocument) {
          const encBuffer = await readFile(created.filePath);
          await ctx.gateway.sendDocument(ctx.message.chatId, encBuffer, {
            mimetype: 'application/octet-stream',
            fileName: created.fileName,
            caption: `Encrypted session backup (${created.fileCount} files, AES-256-GCM)`,
            replyToMessageId: ctx.message.id,
          });
          return;
        }
      }

      await ctx.reply(
        `Encrypted session backup created locally: \`${created.fileName}\` (${(created.sizeBytes / 1024).toFixed(1)} KB, ${created.fileCount} file(s)).`,
      );
    } catch (error) {
      await ctx.reply(`Session backup failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  },
};

const privacyCommand: CommandHandler = {
  name: 'privacy',
  description: 'Control your AI chat history storage: on, off, or clear',
  permission: 'public',
  cooldownMs: 3000,
  async execute(ctx) {
    const userId = await ensureCallerUserId(ctx);
    if (!userId || !ctx.userPreferenceRepository) {
      await ctx.reply('Privacy settings storage is unavailable.');
      return;
    }

    const action = ctx.command.args[0]?.toLowerCase();
    if (!action) {
      const enabled = await ctx.userPreferenceRepository.getSaveChatHistory(userId);
      await ctx.reply(
        [
          '*Your Privacy Settings*',
          `- Save AI Chat History: *${enabled ? 'ON' : 'OFF'}*`,
          '',
          `Usage:`,
          `- ${ctx.command.prefix}privacy on`,
          `- ${ctx.command.prefix}privacy off`,
          `- ${ctx.command.prefix}privacy clear`,
        ].join('\n'),
      );
      return;
    }

    if (action === 'on' || action === 'off') {
      const enabled = action === 'on';
      await ctx.userPreferenceRepository.setSaveChatHistory(userId, enabled);
      await ctx.reply(
        `AI chat history saving is now *${enabled ? 'ON' : 'OFF'}* for your account.`,
      );
      return;
    }

    if (action === 'clear') {
      if (!ctx.conversationRepository) {
        await ctx.reply('Conversation storage is unavailable.');
        return;
      }
      const deletedCount = await ctx.conversationRepository.clearAllUserData(userId);
      await ctx.reply(
        `Cleared ${deletedCount} conversation(s) and all associated AI messages for your account.`,
      );
      return;
    }

    await ctx.reply(`Unknown option "${action}". Use ${ctx.command.prefix}privacy [on|off|clear].`);
  },
};

const restartCommand: CommandHandler = {
  name: 'restart',
  description: 'Gracefully restart NOVA (owner-only)',
  permission: 'owner',
  ownerOnly: true,
  cooldownMs: 5000,
  async execute(ctx) {
    if (!ctx.requestRestart) {
      await ctx.reply('Restart handler is not configured in this environment.');
      return;
    }

    const active = getActiveJobCounts();
    const totalActive =
      active.ai + active.media + active.downloader + active.rmbg + active.screenshot;
    const force = ctx.command.args.includes('--force');

    if (totalActive > 0 && !force) {
      await ctx.reply(
        [
          `There are currently *${totalActive}* active background job(s):`,
          `- AI: ${active.ai}, Media: ${active.media}, Downloader: ${active.downloader}, RMBG: ${active.rmbg}, Screenshot: ${active.screenshot}`,
          `Run \`${ctx.command.prefix}restart --force\` to restart anyway.`,
        ].join('\n'),
      );
      return;
    }

    try {
      await writeFile(
        resolve('.nova-restart.json'),
        JSON.stringify({
          chatId: ctx.message.chatId,
          requestedAt: new Date().toISOString(),
        }),
        'utf8',
      );
    } catch (error) {
      ctx.logger.warn({ err: error }, 'Failed to write .nova-restart.json marker');
    }

    await ctx.reply('NOVA akan restart sekarang...');
    await new Promise((r) => setTimeout(r, 300));
    await ctx.requestRestart(ctx.message.chatId);
  },
};

export const systemPlugin: Plugin = {
  name: 'system',
  version: '2.0.0',
  description: 'System administration, observability, encrypted backup, and user privacy controls',
  defaultEnabled: true,
  protected: true,
  defaultConfig: {},
  commands: [
    pluginsListCommand,
    pluginManageCommand,
    runtimeCommand,
    logsCommand,
    statsCommand,
    healthCommand,
    queueCommand,
    storageCommand,
    backupCommand,
    privacyCommand,
    restartCommand,
  ],
};

export default systemPlugin;
