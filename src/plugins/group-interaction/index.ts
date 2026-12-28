import type {
  CommandContext,
  CommandHandler,
  GroupInfo,
  Plugin,
} from '../../core/types.js';

export interface ParsedGroupEventSpec {
  startDate: Date;
  name: string;
  description?: string;
  locationName?: string;
}

export function parseGroupEventInput(rawArgs: string): ParsedGroupEventSpec {
  const parts = rawArgs
    .split('|')
    .map((p) => p.trim())
    .filter((p) => p.length > 0);

  if (parts.length < 2) {
    throw new Error(
      'Format event tidak valid. Gunakan: !event <YYYY-MM-DD HH:MM> | <Judul> | [Deskripsi/Lokasi]',
    );
  }

  const rawDate = parts[0]!;
  const match = /^(\d{4})-(\d{2})-(\d{2})\s+(\d{2}):(\d{2})$/.exec(rawDate);
  if (!match) {
    throw new Error('Format tanggal tidak valid. Gunakan YYYY-MM-DD HH:MM (waktu WIB).');
  }

  const isoWithWib = `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:00+07:00`;
  const startDate = new Date(isoWithWib);
  if (Number.isNaN(startDate.getTime())) {
    throw new Error('Tanggal atau jam event tidak valid.');
  }

  const name = parts[1]!;
  if (name.length > 100) {
    throw new Error('Judul event maksimal 100 karakter.');
  }

  const third = parts[2];
  const fourth = parts[3];

  return {
    startDate,
    name,
    ...(third ? { description: third } : {}),
    ...(fourth ? { locationName: fourth } : {}),
  };
}

function isCallerGroupAdmin(ctx: CommandContext, groupInfo: GroupInfo): boolean {
  if (ctx.isOwner) {
    return true;
  }

  const senderCandidates = new Set<string>();
  const addNormalized = (raw: string | null | undefined) => {
    if (!raw) return;
    const local = raw.split('@')[0]?.split(':')[0]?.trim();
    if (local) senderCandidates.add(local);
    senderCandidates.add(raw.trim());
  };

  addNormalized(ctx.message.senderId);
  addNormalized(ctx.message.senderPhoneNumber);
  addNormalized(ctx.message.senderLid);

  for (const p of groupInfo.participants) {
    if (p.admin !== 'admin' && p.admin !== 'superadmin') {
      continue;
    }
    const pLocal = p.id.split('@')[0]?.split(':')[0]?.trim();
    const pnLocal = p.phoneNumber?.split('@')[0]?.split(':')[0]?.trim();
    if (
      senderCandidates.has(p.id) ||
      (pLocal && senderCandidates.has(pLocal)) ||
      (pnLocal && senderCandidates.has(pnLocal))
    ) {
      return true;
    }
  }

  return false;
}

const groupInfoCommand: CommandHandler = {
  name: 'groupinfo',
  aliases: ['ginfo'],
  description: 'Show current group metadata and welcome/event settings',
  permission: 'public',
  groupOnly: true,
  cooldownMs: 3000,
  async execute(ctx) {
    if (!ctx.gateway.getGroupInfo) {
      await ctx.reply('Group metadata tidak didukung oleh gateway saat ini.');
      return;
    }

    const info = await ctx.gateway.getGroupInfo(ctx.message.chatId);
    if (!info) {
      await ctx.reply('Gagal mengambil informasi grup.');
      return;
    }

    const adminsCount = info.participants.filter(
      (p) => p.admin === 'admin' || p.admin === 'superadmin',
    ).length;
    const settings = ctx.groupSettingsRepository
      ? await ctx.groupSettingsRepository.getByChatId(ctx.message.chatId)
      : null;

    const createdStr = info.creationSec
      ? new Date(info.creationSec * 1000).toLocaleDateString('id-ID', {
          timeZone: 'Asia/Jakarta',
          year: 'numeric',
          month: 'short',
          day: 'numeric',
        })
      : 'unknown';
    const desc = info.description
      ? info.description.length > 300
        ? `${info.description.slice(0, 300)}...`
        : info.description
      : '_Tidak ada deskripsi_';

    await ctx.reply(
      [
        `*Group Info: ${info.subject}*`,
        `- ID: \`${info.id}\``,
        `- Members: ${info.size} (Admins: ${adminsCount})`,
        `- Created: ${createdStr}`,
        `- Owner: ${info.ownerJid ? `\`${info.ownerJid}\`` : 'unknown'}`,
        `- Announce Only: ${info.announce ? 'Yes' : 'No'} | Restrict Edit: ${info.restrict ? 'Yes' : 'No'}`,
        `- Welcome: ${settings?.welcomeEnabled ? 'ON' : 'OFF'} | Leave: ${settings?.leaveEnabled ? 'ON' : 'OFF'} | Events: ${settings?.eventsEnabled ? 'ON' : 'OFF'}`,
        '',
        `*Deskripsi:*`,
        desc,
      ].join('\n'),
    );
  },
};

const groupAdminsCommand: CommandHandler = {
  name: 'groupadmins',
  aliases: ['admins'],
  description: 'List current group admins',
  permission: 'public',
  groupOnly: true,
  cooldownMs: 3000,
  async execute(ctx) {
    if (!ctx.gateway.getGroupInfo) {
      await ctx.reply('Group metadata tidak didukung oleh gateway saat ini.');
      return;
    }

    const info = await ctx.gateway.getGroupInfo(ctx.message.chatId);
    if (!info) {
      await ctx.reply('Gagal mengambil daftar admin grup.');
      return;
    }

    const admins = info.participants.filter(
      (p) => p.admin === 'admin' || p.admin === 'superadmin',
    );
    if (admins.length === 0) {
      await ctx.reply('Tidak ada admin yang terdata di grup ini.');
      return;
    }

    const lines = [`*Admins of ${info.subject}* (${admins.length})`, ''];
    const mentions: string[] = [];
    for (let i = 0; i < admins.length; i++) {
      const a = admins[i]!;
      const local = a.id.split('@')[0]?.split(':')[0] ?? a.id;
      const role = a.admin === 'superadmin' ? 'Owner/Superadmin' : 'Admin';
      lines.push(`${i + 1}. @${local} (${role})`);
      mentions.push(a.id);
    }

    await ctx.gateway.sendText(ctx.message.chatId, lines.join('\n'), ctx.message.id, mentions);
  },
};

const groupInviteCommand: CommandHandler = {
  name: 'groupinvite',
  description: 'Get group invite link (group admin or bot owner only)',
  permission: 'public',
  groupOnly: true,
  cooldownMs: 5000,
  async execute(ctx) {
    if (!ctx.gateway.getGroupInfo || !ctx.gateway.getGroupInviteCode) {
      await ctx.reply('Group invite tidak didukung oleh gateway saat ini.');
      return;
    }

    const info = await ctx.gateway.getGroupInfo(ctx.message.chatId);
    if (!info) {
      await ctx.reply('Gagal memverifikasi admin grup.');
      return;
    }

    if (!isCallerGroupAdmin(ctx, info)) {
      await ctx.reply('Perintah ini hanya dapat dijalankan oleh Admin grup atau Owner bot.');
      return;
    }

    try {
      const code = await ctx.gateway.getGroupInviteCode(ctx.message.chatId);
      if (!code) {
        await ctx.reply('Kode invite grup tidak tersedia.');
        return;
      }
      await ctx.reply(
        [
          `*Invite Link: ${info.subject}*`,
          `https://chat.whatsapp.com/${code}`,
          '',
          '_Catatan: Jangan bagikan tautan ini ke publik jika grup bersifat privat._',
        ].join('\n'),
      );
    } catch {
      await ctx.reply(
        'Gagal mengambil invite link. Pastikan bot sudah menjadi Admin di grup ini.',
      );
    }
  },
};

const groupEventsCommand: CommandHandler = {
  name: 'groupevents',
  description: 'Configure welcome, leave, and group event notifications (admin/owner only)',
  permission: 'public',
  groupOnly: true,
  cooldownMs: 3000,
  async execute(ctx) {
    if (!ctx.groupSettingsRepository) {
      await ctx.reply('Group settings repository tidak tersedia.');
      return;
    }

    if (ctx.gateway.getGroupInfo) {
      const info = await ctx.gateway.getGroupInfo(ctx.message.chatId);
      if (info && !isCallerGroupAdmin(ctx, info)) {
        await ctx.reply('Perintah ini hanya dapat dijalankan oleh Admin grup atau Owner bot.');
        return;
      }
    } else if (!ctx.isOwner) {
      await ctx.reply('Perintah ini hanya dapat dijalankan oleh Admin grup atau Owner bot.');
      return;
    }

    const target = ctx.command.args[0]?.toLowerCase();
    const action = ctx.command.args[1]?.toLowerCase();

    if (!target) {
      const current = await ctx.groupSettingsRepository.getByChatId(ctx.message.chatId);
      await ctx.reply(
        [
          '*Group Event Settings*',
          `- Welcome: *${current?.welcomeEnabled ? 'ON' : 'OFF'}*`,
          `- Leave: *${current?.leaveEnabled ? 'ON' : 'OFF'}*`,
          `- Events (promote/demote/subject): *${current?.eventsEnabled ? 'ON' : 'OFF'}*`,
          `- Welcome Template: ${current?.welcomeMessage ?? '_default_'}`,
          '',
          'Penggunaan:',
          `- ${ctx.command.prefix}groupevents welcome [on|off|set <pesan>]`,
          `- ${ctx.command.prefix}groupevents leave [on|off]`,
          `- ${ctx.command.prefix}groupevents events [on|off]`,
        ].join('\n'),
      );
      return;
    }

    if (target === 'welcome' && action === 'set') {
      const template = ctx.command.args.slice(2).join(' ').trim();
      if (!template) {
        await ctx.reply('Masukkan pesan template. Variabel tersedia: `{user}` dan `{group}`.');
        return;
      }
      await ctx.groupSettingsRepository.upsertSettings(ctx.message.chatId, {
        welcomeMessage: template.slice(0, 500),
        updatedBy: ctx.userId ?? null,
      });
      await ctx.reply('Template pesan welcome grup berhasil diperbarui.');
      return;
    }

    if (action !== 'on' && action !== 'off') {
      await ctx.reply(
        `Gunakan: ${ctx.command.prefix}groupevents [welcome|leave|events] [on|off]`,
      );
      return;
    }

    const enabled = action === 'on';
    if (target === 'welcome') {
      await ctx.groupSettingsRepository.upsertSettings(ctx.message.chatId, {
        welcomeEnabled: enabled,
        updatedBy: ctx.userId ?? null,
      });
    } else if (target === 'leave') {
      await ctx.groupSettingsRepository.upsertSettings(ctx.message.chatId, {
        leaveEnabled: enabled,
        updatedBy: ctx.userId ?? null,
      });
    } else if (target === 'events') {
      await ctx.groupSettingsRepository.upsertSettings(ctx.message.chatId, {
        eventsEnabled: enabled,
        updatedBy: ctx.userId ?? null,
      });
    } else {
      await ctx.reply(`Opsi "${target}" tidak dikenal. Pilih welcome, leave, atau events.`);
      return;
    }

    await ctx.reply(
      `Notifikasi *${target}* untuk grup ini sekarang *${enabled ? 'ON' : 'OFF'}*.`,
    );
  },
};

const eventCommand: CommandHandler = {
  name: 'event',
  description: 'Create a WhatsApp group event card (!event YYYY-MM-DD HH:MM | Title | Desc)',
  permission: 'public',
  groupOnly: true,
  cooldownMs: 5000,
  async execute(ctx) {
    let spec: ParsedGroupEventSpec;
    try {
      spec = parseGroupEventInput(ctx.command.rawArgs);
    } catch (error) {
      await ctx.reply(error instanceof Error ? error.message : 'Format event tidak valid.');
      return;
    }

    if (ctx.gateway.sendGroupEvent) {
      try {
        await ctx.gateway.sendGroupEvent(ctx.message.chatId, {
          name: spec.name,
          ...(spec.description ? { description: spec.description } : {}),
          startDate: spec.startDate,
          ...(spec.locationName ? { locationName: spec.locationName } : {}),
        });
        return;
      } catch (error) {
        ctx.logger.warn(
          { err: error, chatId: ctx.message.chatId },
          'Native group event failed, falling back to text card',
        );
      }
    }

    const wibFormatted = spec.startDate.toLocaleString('id-ID', {
      timeZone: 'Asia/Jakarta',
      dateStyle: 'full',
      timeStyle: 'short',
    });
    const lines = [
      `*Event: ${spec.name}*`,
      `- Waktu: ${wibFormatted} WIB`,
      ...(spec.description ? [`- Catatan: ${spec.description}`] : []),
      ...(spec.locationName ? [`- Lokasi: ${spec.locationName}`] : []),
    ];
    await ctx.reply(lines.join('\n'));
  },
};

const quickCommand: CommandHandler = {
  name: 'quick',
  description: 'Open interactive quick-reply or list menu with numbered text fallback',
  permission: 'public',
  cooldownMs: 3000,
  async execute(ctx) {
    const mode = ctx.command.args[0]?.toLowerCase();
    const p = ctx.command.prefix;

    if (mode === 'list' && ctx.gateway.sendListMessage) {
      await ctx.gateway.sendListMessage(ctx.message.chatId, {
        title: `${ctx.botName} Quick Menu`,
        text: 'Pilih kategori atau perintah di bawah ini:',
        buttonText: 'Buka Menu',
        footer: `${ctx.botName} Interactive`,
        sections: [
          {
            title: 'Umum & Bantuan',
            rows: [
              { id: `${p}help`, title: 'Daftar Perintah', description: 'Lihat semua perintah aktif' },
              { id: `${p}ping`, title: 'Ping Bot', description: 'Cek responsivitas bot' },
              { id: `${p}status`, title: 'Status Bot', description: 'Cek status sistem (owner)' },
            ],
          },
          {
            title: 'Fitur Populer',
            rows: [
              { id: `${p}bal`, title: 'Dompet Token', description: 'Cek saldo & mutasi' },
              { id: `${p}news`, title: 'Berita Terkini', description: 'Berita terbaru hari ini' },
              { id: `${p}kurs 1 USD IDR`, title: 'Kurs USD/IDR', description: 'Cek kurs mata uang' },
            ],
          },
        ],
      });
      return;
    }

    if (ctx.gateway.sendQuickReplies) {
      await ctx.gateway.sendQuickReplies(ctx.message.chatId, {
        text: `*${ctx.botName} Quick Actions*\nPilih perintah cepat di bawah ini:`,
        footer: `Ketik ${p}quick list untuk tampilan daftar`,
        buttons: [
          { id: `${p}help`, title: 'Menu Help' },
          { id: `${p}ping`, title: 'Ping' },
          { id: `${p}bal`, title: 'Cek Saldo' },
          { id: `${p}news`, title: 'Berita' },
          { id: `${p}status`, title: 'Status' },
        ],
      });
      return;
    }

    await ctx.reply(
      [
        `*${ctx.botName} Quick Actions*`,
        `1. Menu Help -> \`${p}help\``,
        `2. Ping -> \`${p}ping\``,
        `3. Cek Saldo -> \`${p}bal\``,
        `4. Berita -> \`${p}news\``,
        `5. Status -> \`${p}status\``,
      ].join('\n'),
    );
  },
};

export const groupInteractionPlugin: Plugin = {
  name: 'group-interaction',
  version: '1.0.0',
  description: 'Group info, group events, native events, and interactive quick-reply/list menus',
  defaultEnabled: true,
  defaultConfig: {},
  commands: [
    groupInfoCommand,
    groupAdminsCommand,
    groupInviteCommand,
    groupEventsCommand,
    eventCommand,
    quickCommand,
  ],
};

export default groupInteractionPlugin;
