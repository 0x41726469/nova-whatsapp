import type { CommandHandler } from '../core/types.js';

function formatUptime(ms: number): string {
  const totalSeconds = Math.floor(ms / 1000);
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  const parts: string[] = [];
  if (days > 0) parts.push(`${days}d`);
  if (hours > 0) parts.push(`${hours}h`);
  if (minutes > 0) parts.push(`${minutes}m`);
  parts.push(`${seconds}s`);
  return parts.join(' ');
}

export const statusCommand: CommandHandler = {
  name: 'status',
  description: 'Show bot runtime and gateway status (owner only)',
  permission: 'owner',
  async execute(ctx) {
    const gatewayStatus = ctx.gateway.getStatus();
    const uptime = formatUptime(Date.now() - ctx.startedAt.getTime());
    const memoryMb = Math.round((process.memoryUsage().rss / 1024 / 1024) * 10) / 10;
    const plugins = ctx.pluginController?.listPlugins() ?? [];
    const enabledCount = plugins.filter((p) => p.state === 'enabled').length;
    const dbStatus = ctx.getDatabaseStatus ? await ctx.getDatabaseStatus() : 'disabled';
    const aiProviders = ctx.aiRouter?.isEnabled()
      ? ctx.aiRouter.listConfiguredProviders().join(', ')
      : 'disabled';

    const lines = [
      `*${ctx.botName} Status*`,
      `- Connection: ${gatewayStatus.connection}`,
      `- Supabase: ${dbStatus}`,
      `- AI: ${aiProviders}`,
      `- Uptime: ${uptime}`,
      `- Reconnect Attempts: ${gatewayStatus.reconnectAttempts}`,
      `- Memory (RSS): ${memoryMb} MB`,
      `- Node.js: ${process.version}`,
      `- Plugins: ${enabledCount}/${plugins.length} enabled`,
      `- Owner Verified: ${ctx.isOwner ? 'yes' : 'no'}`,
    ];

    await ctx.reply(lines.join('\n'));
  },
};
