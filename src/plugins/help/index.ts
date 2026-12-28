import type { CommandHandler, Plugin, RegisteredCommand } from '../../core/types.js';

function isOwnerOnly(handler: CommandHandler): boolean {
  return handler.permission === 'owner' || handler.ownerOnly === true;
}

function formatCommandDetail(entry: RegisteredCommand, prefix: string): string {
  const { handler, ownerKey } = entry;
  const aliases =
    handler.aliases && handler.aliases.length > 0
      ? handler.aliases.map((a) => `${prefix}${a}`).join(', ')
      : 'none';
  const scope = handler.groupOnly ? 'group only' : handler.privateOnly ? 'private only' : 'all chats';
  const permission = isOwnerOnly(handler) ? 'owner' : 'public';

  return [
    `*${prefix}${handler.name}*`,
    `- Description: ${handler.description}`,
    `- Plugin: ${ownerKey}`,
    `- Aliases: ${aliases}`,
    `- Permission: ${permission}`,
    `- Scope: ${scope}`,
  ].join('\n');
}

const helpCommand: CommandHandler = {
  name: 'help',
  aliases: ['menu'],
  description: 'Show available commands dynamically or inspect a specific command',
  permission: 'public',
  cooldownMs: 2000,
  async execute(ctx) {
    const allRegistered = ctx.listCommands ? ctx.listCommands() : [];
    const enabledPluginNames = new Set(
      (ctx.pluginController?.listPlugins() ?? [])
        .filter((p) => p.state === 'enabled')
        .map((p) => p.name),
    );

    const visibleCommands = allRegistered.filter((entry) => {
      if (entry.ownerKey !== 'core' && !enabledPluginNames.has(entry.ownerKey)) {
        return false;
      }
      if (isOwnerOnly(entry.handler) && !ctx.isOwner) {
        return false;
      }
      return true;
    });

    const targetName = ctx.command.args[0]?.trim().toLowerCase().replace(/^!/, '');
    if (targetName) {
      const matched = visibleCommands.find(
        (entry) =>
          entry.handler.name.toLowerCase() === targetName ||
          (entry.handler.aliases ?? []).some((a) => a.toLowerCase() === targetName),
      );
      if (!matched) {
        await ctx.reply(`Command "${targetName}" not found.`);
        return;
      }
      await ctx.reply(formatCommandDetail(matched, ctx.command.prefix));
      return;
    }

    const grouped = new Map<string, RegisteredCommand[]>();
    for (const entry of visibleCommands) {
      const list = grouped.get(entry.ownerKey) ?? [];
      list.push(entry);
      grouped.set(entry.ownerKey, list);
    }

    const lines = [`*${ctx.botName} Command Menu*`];
    for (const [groupName, entries] of grouped.entries()) {
      lines.push('', `*${groupName.toUpperCase()}*`);
      for (const entry of entries) {
        const aliasTag =
          entry.handler.aliases && entry.handler.aliases.length > 0
            ? ` (${entry.handler.aliases.map((a) => `${ctx.command.prefix}${a}`).join(', ')})`
            : '';
        lines.push(`- ${ctx.command.prefix}${entry.handler.name}${aliasTag}: ${entry.handler.description}`);
      }
    }

    lines.push('', `Tip: Use ${ctx.command.prefix}help <command> for details.`);
    await ctx.reply(lines.join('\n'));
  },
};

export const helpPlugin: Plugin = {
  name: 'help',
  version: '1.0.0',
  description: 'Dynamic command menu and command usage helper',
  defaultEnabled: true,
  defaultConfig: {},
  commands: [helpCommand],
};

export default helpPlugin;
