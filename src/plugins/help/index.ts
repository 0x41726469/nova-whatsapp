import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { CommandHandler, Plugin, RegisteredCommand } from '../../core/types.js';

const MENU_BANNER_PATH = resolve('assets/menu.png');

interface CategoryMeta {
  key: string;
  label: string;
  emoji: string;
  aliases: string[];
  plugins: string[];
  tagline: string;
}

const CATEGORIES: readonly CategoryMeta[] = [
  {
    key: 'dasar',
    label: 'Dasar',
    emoji: '🏠',
    aliases: ['core', 'home', 'umum'],
    plugins: ['core', 'help', 'utility'],
    tagline: 'Cek bot, menu, hitung, & cuaca',
  },
  {
    key: 'ai',
    label: 'AI & Asisten',
    emoji: '🤖',
    aliases: ['smart', 'gpt'],
    plugins: ['ai', 'ai-multimodal', 'ai-advanced'],
    tagline: 'Chat pintar, ringkas, OCR, & koding',
  },
  {
    key: 'media',
    label: 'Media & Stiker',
    emoji: '🎬',
    aliases: ['sticker', 'stiker', 'downloader', 'dl'],
    plugins: ['sticker', 'media', 'downloader', 'heavy-media'],
    tagline: 'Stiker, unduh sosmed, & konversi file',
  },
  {
    key: 'produktif',
    label: 'Produktif',
    emoji: '📝',
    aliases: ['productivity', 'reminder', 'vault', 'notes'],
    plugins: ['reminder', 'productivity', 'personal-vault', 'smart-productivity'],
    tagline: 'Pengingat, catatan, todo, & jadwal',
  },
  {
    key: 'cari',
    label: 'Cari & Info',
    emoji: '🔎',
    aliases: ['search', 'info'],
    plugins: ['search-info'],
    tagline: 'Web, berita, kurs, wiki, & lokasi',
  },
  {
    key: 'jaringan',
    label: 'Jaringan',
    emoji: '🌐',
    aliases: ['net', 'nettools', 'network'],
    plugins: ['nettools'],
    tagline: 'DNS, IP, SSL, port, & monitor uptime',
  },
  {
    key: 'otomasi',
    label: 'Otomasi',
    emoji: '⚙️',
    aliases: ['automation', 'workflow', 'wf'],
    plugins: ['automation', 'automation-monitors', 'workflows-agent'],
    tagline: 'Jadwal pesan, trigger, RSS, & alur',
  },
  {
    key: 'game',
    label: 'Game & Seru',
    emoji: '🎮',
    aliases: ['hiburan', 'entertainment', 'economy', 'rpg'],
    plugins: ['economy', 'entertainment', 'progression-rpg'],
    tagline: 'Suit, trivia, wordle, TTT, & RPG',
  },
  {
    key: 'grup',
    label: 'Grup & Interaksi',
    emoji: '💬',
    aliases: ['group', 'interaction', 'poll'],
    plugins: ['interaction', 'group-interaction'],
    tagline: 'Poll, react, info grup, & event',
  },
  {
    key: 'sistem',
    label: 'Sistem (Owner)',
    emoji: '🛠️',
    aliases: ['system', 'admin', 'owner'],
    plugins: ['system'],
    tagline: 'Status, log, backup, & restart',
  },
];

const COMMAND_EXAMPLES_ID: Readonly<Record<string, { desc: string; example: string }>> = {
  ping: { desc: 'Cek bot nyala & responnya', example: 'ping' },
  status: { desc: 'Lihat status koneksi & uptime bot', example: 'status' },
  help: { desc: 'Tampilkan menu atau info command', example: 'help weather' },
  calc: { desc: 'Hitung ekspresi matematika aman', example: 'calc (12+8)*3' },
  weather: { desc: 'Cek cuaca kota sekarang', example: 'weather Jakarta' },
  ai: { desc: 'Tanya jawab santai sama AI', example: 'ai jelasin docker singkat' },
  model: { desc: 'Ganti atau lihat model AI aktif', example: 'model list' },
  reset: { desc: 'Reset riwayat obrolan AI', example: 'reset' },
  translate: { desc: 'Terjemahkan teks ke bahasa lain', example: 'tr en selamat pagi' },
  summarize: { desc: 'Ringkas teks panjang jadi pendek', example: 'tldr <teks>' },
  sticker: { desc: 'Ubah foto/video/GIF jadi stiker', example: 's (reply gambar)' },
  toimg: { desc: 'Ubah stiker balik jadi gambar', example: 'toimg (reply stiker)' },
  tiktok: { desc: 'Unduh video TikTok publik', example: 'tt https://vt.tiktok.com/...' },
  ig: { desc: 'Unduh video/Reels Instagram publik', example: 'ig https://instagram.com/reel/...' },
  yt: { desc: 'Unduh video YouTube publik', example: 'yt https://youtu.be/...' },
  remind: { desc: 'Pasang pengingat durasi cepat', example: 'remind 15m matiin kompor' },
  sremind: { desc: 'Pengingat bahasa natural (WIB)', example: 'sremind besok jam 9 pagi rapat' },
  reminders: { desc: 'Lihat daftar pengingat aktif', example: 'reminders' },
  todo: { desc: 'Atur daftar tugas harian', example: 'todo add beli kopi' },
  note: { desc: 'Catatan pribadi (khusus japri)', example: 'note add ide konten' },
  kurs: { desc: 'Konversi mata uang cepat', example: 'kurs 100 USD IDR' },
  wiki: { desc: 'Cari ringkasan Wikipedia', example: 'wiki Indonesia' },
  search: { desc: 'Cari informasi di web', example: 'search berita teknologi' },
  news: { desc: 'Berita terbaru via RSS', example: 'news ekonomi' },
  rps: { desc: 'Main suit batu-gunting-kertas', example: 'rps gunting' },
  trivia: { desc: 'Kuis trivia seru per chat', example: 'trivia start' },
  wordle: { desc: 'Tebak kata 5 huruf', example: 'wordle start' },
  ttt: { desc: 'Main Tic-Tac-Toe lawan bot/temen', example: 'ttt' },
  rpg: { desc: 'Petualangan text RPG ringan', example: 'rpg start warrior' },
  xp: { desc: 'Cek level dan XP kamu', example: 'xp' },
  bal: { desc: 'Cek saldo token kamu', example: 'bal' },
  daily: { desc: 'Klaim bonus token harian', example: 'daily' },
  poll: { desc: 'Bikin voting/polling di chat', example: 'poll Makan apa? | Bakso | Mie' },
  groupinfo: { desc: 'Lihat info & member grup', example: 'groupinfo' },
  music: { desc: 'Cari info lagu & artis', example: 'music Coldplay Yellow' },
  lyrics: { desc: 'Cari lirik lagu', example: 'lyrics Coldplay - Yellow' },
};

function isOwnerOnly(handler: CommandHandler): boolean {
  return handler.permission === 'owner' || handler.ownerOnly === true;
}

function getCommandSummaryId(entry: RegisteredCommand, prefix: string): { desc: string; example: string } {
  const custom = COMMAND_EXAMPLES_ID[entry.handler.name.toLowerCase()];
  if (custom) {
    return {
      desc: custom.desc,
      example: `${prefix}${custom.example}`,
    };
  }
  return {
    desc: entry.handler.description,
    example: `${prefix}${entry.handler.name}`,
  };
}

function findCategoryForPlugin(pluginName: string): CategoryMeta {
  const found = CATEGORIES.find((cat) => cat.plugins.includes(pluginName));
  if (found) return found;
  return {
    key: pluginName.toLowerCase(),
    label: pluginName,
    emoji: '📦',
    aliases: [],
    plugins: [pluginName],
    tagline: 'Fitur tambahan',
  };
}

function matchCategory(query: string, available: readonly CategoryMeta[]): CategoryMeta | null {
  const clean = query.trim().toLowerCase();
  return (
    available.find(
      (cat) =>
        cat.key === clean ||
        cat.label.toLowerCase() === clean ||
        cat.aliases.includes(clean) ||
        cat.plugins.includes(clean),
    ) ?? null
  );
}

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
  const access = isOwnerOnly(handler) ? 'khusus owner' : 'publik';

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

    const visibleCommands = allRegistered.filter((entry) => {
      if (entry.ownerKey !== 'core' && !enabledPluginNames.has(entry.ownerKey)) {
        return false;
      }
      if (isOwnerOnly(entry.handler) && !ctx.isOwner) {
        return false;
      }
      return true;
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
      // 1. Check category match first (!menu ai, !menu media, etc.)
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
                footer: `Tap tombol buat lihat contoh`,
                buttons,
              });
            } catch (err) {
              ctx.logger.warn({ err }, 'Failed to send category quick-reply buttons (non-fatal)');
            }
          }
          return;
        }
      }

      // 2. Check specific command or alias match (!help weather)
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

    // Send banner image + short category caption; fall back to plain text if image fails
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

    // Send clickable interactive category list when supported (fail-soft with existing gateway fallback)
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
