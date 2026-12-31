import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import {
  type CategoryMeta,
  filterVisibleCommands,
  findCategoryForPlugin,
  getCommandSummaryId,
  isOwnerOnlyCommand,
  matchCategory,
} from '../../core/feature-catalog.js';
import type { CommandHandler, Plugin, RegisteredCommand } from '../../core/types.js';

const MENU_BANNER_PATH = resolve('assets/menu.png');

function formatCommandDetailId(entry: RegisteredCommand, prefix: string): string {
  const { handler, ownerKey } = entry;
  const { desc, example } = getCommandSummaryId(entry, prefix);
  const aliases =
    handler.aliases && handler.aliases.length > 0
      ? handler.aliases.map((a) => `\`${prefix}${a}\``).join(', ')
      : 'tidak ada';
  const scope = handler.groupOnly
    ? 'khusus grup'
    : handler.privateOnly
      ? 'khusus japri'
      : 'semua chat';
  const access = isOwnerOnlyCommand(handler) ? 'khusus owner' : 'publik';

  return [
    `*${prefix}${handler.name}*`,
    `• Penjelasan: ${desc}`,
    `• Contoh: \`${example}\``,
    `• Alias: ${aliases}`,
    `• Akses: ${access} • Area: ${scope}`,
    `• Kategori: ${findCategoryForPlugin(ownerKey).label}`,
  ].join('\n');
}

function formatCategoryList(
  category: CategoryMeta,
  entries: readonly RegisteredCommand[],
  prefix: string,
): string {
  const lines = [`${category.emoji} *Menu ${category.label}*`, ''];
  for (const entry of entries) {
    const { desc, example } = getCommandSummaryId(entry, prefix);
    lines.push(`• *${prefix}${entry.handler.name}* — ${desc}`);
    lines.push(`  Contoh: \`${example}\``);
  }
  lines.push('', `Detail satu command: \`${prefix}help <nama>\``);
  return lines.join('\n');
}

function buildMainMenuCaption(
  botName: string,
  prefix: string,
  grouped: ReadonlyMap<string, { meta: CategoryMeta; entries: RegisteredCommand[] }>,
): string {
  const lines = [
    `Halo! Ini menu *${botName}* 👋`,
    `Pilih kategori pakai \`${prefix}menu <kategori>\`:`,
    '',
  ];

  for (const { meta, entries } of grouped.values()) {
    const preview = entries
      .slice(0, 3)
      .map((e) => `\`${prefix}${e.handler.name}\``)
      .join(', ');
    lines.push(`${meta.emoji} *${meta.label}* (\`${meta.key}\`) — ${meta.tagline}`);
    lines.push(`   ${preview}${entries.length > 3 ? `, +${entries.length - 3} lagi` : ''}`);
  }

  lines.push('', `Info lengkap command: \`${prefix}help <command>\``);
  return lines.join('\n');
}

const helpCommand: CommandHandler = {
  name: 'help',
  aliases: ['menu'],
  description: 'Tampilkan menu kategori atau bantuan satu command',
  permission: 'public',
  cooldownMs: 2000,
  async execute(ctx) {
    const prefix = ctx.command.prefix;
    const allRegistered = ctx.listCommands ? ctx.listCommands() : [];
    const enabledPluginNames = new Set(
      (ctx.pluginController?.listPlugins() ?? [])
        .filter((p) => p.state === 'enabled')
        .map((p) => p.name),
    );

    const visibleCommands = filterVisibleCommands({
      allRegistered,
      enabledPluginNames,
      isOwner: ctx.isOwner,
    });

    const grouped = new Map<string, { meta: CategoryMeta; entries: RegisteredCommand[] }>();
    for (const entry of visibleCommands) {
      const meta = findCategoryForPlugin(entry.ownerKey);
      const bucket = grouped.get(meta.key) ?? { meta, entries: [] };
      bucket.entries.push(entry);
      grouped.set(meta.key, bucket);
    }

    const rawArg = ctx.command.args[0]?.trim().toLowerCase() ?? '';
    const targetName = rawArg.startsWith(prefix) ? rawArg.slice(prefix.length) : rawArg.replace(/^!/, '');

    if (targetName) {
      const availableMetas = Array.from(grouped.values()).map((g) => g.meta);
      const matchedCategory = matchCategory(targetName, availableMetas);
      if (matchedCategory) {
        const bucket = grouped.get(matchedCategory.key);
        if (bucket && bucket.entries.length > 0) {
          await ctx.reply(formatCategoryList(bucket.meta, bucket.entries, prefix));

          if (ctx.interactiveMessagesEnabled !== false && ctx.gateway.sendQuickReplies) {
            try {
              const buttons = [
                { id: `${prefix}menu`, title: 'Semua Kategori' },
                ...bucket.entries.slice(0, 4).map((e) => ({
                  id: `${prefix}help ${e.handler.name}`,
                  title: `${prefix}${e.handler.name}`.slice(0, 20),
                })),
              ];
              await ctx.gateway.sendQuickReplies(ctx.message.chatId, {
                text: `Opsi cepat kategori *${bucket.meta.label}*:`,
                footer: 'Tap tombol buat lihat contoh',
                buttons,
              });
            } catch (err) {
              ctx.logger.warn({ err }, 'Failed to send category quick-reply buttons (non-fatal)');
            }
          }
          return;
        }
      }

      const matchedCmd = visibleCommands.find(
        (entry) =>
          entry.handler.name.toLowerCase() === targetName ||
          (entry.handler.aliases ?? []).some((a) => a.toLowerCase() === targetName),
      );
      if (matchedCmd) {
        await ctx.reply(formatCommandDetailId(matchedCmd, prefix));
        return;
      }

      await ctx.reply(
        `Kategori atau command "${targetName}" nggak ketemu. Cek \`${prefix}menu\` buat lihat daftarnya.`,
      );
      return;
    }

    const caption = buildMainMenuCaption(ctx.botName, prefix, grouped);

    let bannerSent = false;
    if (ctx.gateway.sendImage) {
      try {
        const bannerBuffer = await readFile(MENU_BANNER_PATH);
        await ctx.gateway.sendImage(ctx.message.chatId, bannerBuffer, {
          caption,
          replyToMessageId: ctx.message.id,
        });
        bannerSent = true;
      } catch (error) {
        ctx.logger.warn(
          { err: error, bannerPath: MENU_BANNER_PATH },
          'Failed to send menu banner image; falling back to text menu',
        );
      }
    }

    if (!bannerSent) {
      await ctx.reply(caption);
    }

    if (ctx.interactiveMessagesEnabled !== false && ctx.gateway.sendListMessage && grouped.size > 0) {
      try {
        const rows = Array.from(grouped.values())
          .slice(0, 10)
          .map(({ meta, entries }) => ({
            id: `${prefix}menu ${meta.key}`,
            title: `${meta.emoji} ${meta.label}`.slice(0, 24),
            description: `${meta.tagline} (${entries.length})`.slice(0, 72),
          }));
        await ctx.gateway.sendListMessage(ctx.message.chatId, {
          title: `${ctx.botName} Menu`,
          text: 'Atau pilih kategori langsung dari tombol di bawah:',
          buttonText: 'Pilih Kategori',
          footer: `${ctx.botName} • Interactive Menu`,
          sections: [{ title: 'Kategori Aktif', rows }],
        });
      } catch (error) {
        ctx.logger.warn(
          { err: error },
          'Failed to send interactive menu list; text/banner menu already delivered',
        );
      }
    }
  },
};

export const helpPlugin: Plugin = {
  name: 'help',
  version: '1.1.0',
  description: 'Menu kategori bergambar dan bantuan command bahasa Indonesia',
  defaultEnabled: true,
  defaultConfig: {},
  commands: [helpCommand],
};

export default helpPlugin;
