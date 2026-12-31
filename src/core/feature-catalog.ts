import type { CommandHandler, RegisteredCommand } from './types.js';

export interface CategoryMeta {
  key: string;
  label: string;
  emoji: string;
  aliases: string[];
  plugins: string[];
  tagline: string;
}

export const MENU_CATEGORIES: readonly CategoryMeta[] = [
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

export const COMMAND_EXAMPLES_ID: Readonly<Record<string, { desc: string; example: string }>> = {
  ping: { desc: 'Cek bot nyala & responnya', example: 'ping' },
  status: { desc: 'Lihat status koneksi & uptime bot', example: 'status' },
  help: { desc: 'Tampilkan menu kategori atau info command', example: 'help weather' },
  calc: { desc: 'Hitung ekspresi matematika aman', example: 'calc (12+8)*3' },
  weather: { desc: 'Cek cuaca kota sekarang', example: 'weather Jakarta' },
  ai: { desc: 'Tanya jawab santai sama AI', example: 'ai jelasin docker singkat' },
  model: { desc: 'Ganti atau lihat model AI aktif', example: 'model list' },
  reset: { desc: 'Reset riwayat obrolan AI', example: 'reset' },
  translate: { desc: 'Terjemahkan teks ke bahasa lain', example: 'tr en selamat pagi' },
  summarize: { desc: 'Ringkas teks panjang jadi pendek', example: 'tldr <teks>' },
  sticker: { desc: 'Ubah foto/video/GIF jadi stiker', example: 's (reply gambar)' },
  toimg: { desc: 'Ubah stiker balik jadi gambar', example: 'toimg (reply stiker)' },
  dl: { desc: 'Unduh video publik sosmed otomatis', example: 'dl https://instagram.com/reel/...' },
  tiktok: { desc: 'Unduh video TikTok publik', example: 'tt https://vt.tiktok.com/...' },
  ig: { desc: 'Unduh video/Reels Instagram publik', example: 'ig https://instagram.com/reel/...' },
  yt: { desc: 'Unduh video YouTube publik', example: 'yt https://youtu.be/...' },
  fb: { desc: 'Unduh video/Reels Facebook publik', example: 'fb https://www.facebook.com/...' },
  pin: { desc: 'Unduh video Pinterest publik', example: 'pin https://pin.it/...' },
  spotify: { desc: 'Cek metadata lagu/playlist Spotify', example: 'sp https://open.spotify.com/...' },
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

export function isOwnerOnlyCommand(handler: CommandHandler): boolean {
  return handler.permission === 'owner' || handler.ownerOnly === true;
}

export function getCommandSummaryId(
  entry: RegisteredCommand,
  prefix: string,
): { desc: string; example: string } {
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

export function findCategoryForPlugin(pluginName: string): CategoryMeta {
  const found = MENU_CATEGORIES.find((cat) => cat.plugins.includes(pluginName));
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

export function matchCategory(query: string, available: readonly CategoryMeta[]): CategoryMeta | null {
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

export function filterVisibleCommands(params: {
  allRegistered: readonly RegisteredCommand[];
  enabledPluginNames: ReadonlySet<string>;
  isOwner: boolean;
}): RegisteredCommand[] {
  return params.allRegistered.filter((entry) => {
    if (entry.ownerKey !== 'core' && !params.enabledPluginNames.has(entry.ownerKey)) {
      return false;
    }
    if (isOwnerOnlyCommand(entry.handler) && !params.isOwner) {
      return false;
    }
    return true;
  });
}

/**
 * Builds a concise, accurate feature catalog for AI system prompts directly from the live CommandRegistry.
 * Only includes enabled plugins and hides owner-only commands from non-owners.
 */
export function buildFeatureCatalogPrompt(params: {
  allRegistered: readonly RegisteredCommand[];
  enabledPluginNames: ReadonlySet<string>;
  isOwner: boolean;
  prefix: string;
}): string {
  const visible = filterVisibleCommands(params);
  if (visible.length === 0) {
    return '';
  }

  const grouped = new Map<string, { meta: CategoryMeta; entries: RegisteredCommand[] }>();
  for (const entry of visible) {
    const meta = findCategoryForPlugin(entry.ownerKey);
    const bucket = grouped.get(meta.key) ?? { meta, entries: [] };
    bucket.entries.push(entry);
    grouped.set(meta.key, bucket);
  }

  const lines = [
    `KATALOG FITUR AKTIF BOT (sumber kebenaran tunggal — pakai prefix "${params.prefix}"):`,
  ];

  for (const { meta, entries } of grouped.values()) {
    lines.push(`[${meta.label} — ${params.prefix}menu ${meta.key}]`);
    for (const entry of entries) {
      const { desc, example } = getCommandSummaryId(entry, params.prefix);
      lines.push(`- ${params.prefix}${entry.handler.name}: ${desc} (contoh: ${example})`);
    }
  }

  return lines.join('\n');
}
