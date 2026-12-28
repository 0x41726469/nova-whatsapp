import type { CommandHandler } from '../core/types.js';
import { runNetworkPing } from '../plugins/nettools/diagnostics.js';
import { SSRFError } from '../utils/ssrf-guard.js';

const inFlightPingUsers = new Set<string>();

export const pingCommand: CommandHandler = {
  name: 'ping',
  aliases: ['p'],
  description: 'Check bot responsiveness (!ping) or ICMP ping a host (!ping <host>)',
  permission: 'public',
  cooldownMs: 3000,
  async execute(ctx) {
    const target = ctx.command.args[0]?.trim();
    if (!target) {
      const latencyMs = Math.max(0, Date.now() - ctx.message.timestamp);
      await ctx.reply(`Pong! (${ctx.botName} | ~${latencyMs}ms)`);
      return;
    }

    const nettoolsPlugin = ctx.pluginController
      ?.listPlugins()
      .find((p) => p.name === 'nettools');
    if (nettoolsPlugin && nettoolsPlugin.state !== 'enabled') {
      await ctx.reply('Network ping is unavailable while the nettools plugin is disabled.');
      return;
    }

    if (inFlightPingUsers.has(ctx.message.senderId)) {
      await ctx.reply('Please wait for your previous ping request to finish.');
      return;
    }

    inFlightPingUsers.add(ctx.message.senderId);
    try {
      const res = await runNetworkPing(target);
      const rttLine =
        res.minMs && res.avgMs && res.maxMs
          ? `- RTT (min/avg/max): ${res.minMs} / ${res.avgMs} / ${res.maxMs}`
          : '- RTT: unavailable (host may drop ICMP)';
      const lines = [
        `*Ping: ${res.host}* (${res.resolvedIp})`,
        `- Packet Loss: ${res.packetLossPct}`,
        rttLine,
      ];
      await ctx.reply(lines.join('\n'));
    } catch (error) {
      if (error instanceof SSRFError) {
        await ctx.reply(`Blocked by SSRF guard: ${error.message}`);
        return;
      }
      await ctx.reply(`Ping failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      inFlightPingUsers.delete(ctx.message.senderId);
    }
  },
};
