import { randomUUID } from 'node:crypto';
import type { PollRecord } from '../../core/repositories.js';
import type {
  CommandHandler,
  MessageKeyRef,
  Plugin,
  PresenceState,
} from '../../core/types.js';

export interface ParsedPollSpec {
  question: string;
  options: string[];
  selectableCount: number;
  multi: boolean;
}

export function parsePollInput(rawArgs: string): ParsedPollSpec {
  const multi = /(?:^|\s)--multi(?:\s|$)/i.test(rawArgs);
  const cleanedRaw = rawArgs.replace(/(?:^|\s)--multi(?=\s|$)/gi, ' ').trim();
  const segments = cleanedRaw
    .split('|')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  if (segments.length < 3) {
    throw new Error(
      'Format poll tidak valid. Gunakan: !poll <pertanyaan> | <opsi 1> | <opsi 2> [...maks 12 opsi] [--multi]',
    );
  }

  const question = segments[0]!;
  const options = segments.slice(1);

  if (question.length > 255) {
    throw new Error('Pertanyaan poll terlalu panjang (maksimal 255 karakter).');
  }
  if (options.length < 2 || options.length > 12) {
    throw new Error('Jumlah opsi poll harus antara 2 sampai 12.');
  }

  const seen = new Set<string>();
  for (const opt of options) {
    if (opt.length > 100) {
      throw new Error(`Opsi "${opt.slice(0, 20)}..." melebihi batas 100 karakter.`);
    }
    const lower = opt.toLowerCase();
    if (seen.has(lower)) {
      throw new Error(`Opsi poll duplikat: "${opt}".`);
    }
    seen.add(lower);
  }

  return {
    question,
    options,
    selectableCount: multi ? options.length : 1,
    multi,
  };
}

function renderProgressBar(ratio: number, width = 10): string {
  const filled = Math.max(0, Math.min(width, Math.round(ratio * width)));
  return '█'.repeat(filled) + '░'.repeat(width - filled);
}

export function formatPollResultText(poll: PollRecord): string {
  const voterCounts = poll.options.map((opt) => ({
    name: opt,
    count: Array.isArray(poll.votesJson[opt]) ? poll.votesJson[opt]!.length : 0,
  }));

  const uniqueVoters = new Set<string>();
  for (const opt of poll.options) {
    const voters = poll.votesJson[opt];
    if (Array.isArray(voters)) {
      for (const v of voters) {
        uniqueVoters.add(v);
      }
    }
  }

  const totalSelections = voterCounts.reduce((acc, item) => acc + item.count, 0);
  const lines: string[] = [
    `*Poll Result* (\`${poll.shortId}\`)`,
    `*${poll.question}*`,
    `Status: ${poll.isClosed ? 'Closed' : 'Open'} | Mode: ${poll.selectableCount > 1 ? 'Multi-choice' : 'Single-choice'} | Voters: ${uniqueVoters.size}`,
    '',
  ];

  for (const item of voterCounts) {
    const pct = totalSelections > 0 ? Math.round((item.count / totalSelections) * 100) : 0;
    const bar = renderProgressBar(totalSelections > 0 ? item.count / totalSelections : 0);
    lines.push(`- ${item.name}`);
    lines.push(`  [${bar}] ${pct}% (${item.count})`);
  }

  if (totalSelections === 0) {
    lines.push('');
    lines.push('_Belum ada vote terdekripsi yang diterima untuk poll ini._');
  }

  return lines.join('\n');
}

const VALID_PRESENCE_STATES: readonly PresenceState[] = [
  'available',
  'unavailable',
  'composing',
  'recording',
  'paused',
];

const reactCommand: CommandHandler = {
  name: 'react',
  description: 'React to a replied message (or current message) with an emoji, or clear',
  permission: 'public',
  cooldownMs: 2000,
  async execute(ctx) {
    const raw = ctx.command.args[0]?.trim();
    if (!raw) {
      await ctx.reply(`Gunakan: ${ctx.command.prefix}react <emoji|clear> (reply pesan target jika ingin mereaksi pesan lain).`);
      return;
    }

    if (!ctx.gateway.sendReaction) {
      await ctx.reply('Reaction tidak didukung oleh gateway saat ini.');
      return;
    }

    const isClear = raw.toLowerCase() === 'clear' || raw.toLowerCase() === 'remove';
    if (!isClear && raw.length > 16) {
      await ctx.reply('Emoji reaksi terlalu panjang.');
      return;
    }

    let targetKey: MessageKeyRef;
    if (ctx.message.quotedMessageId) {
      targetKey = {
        remoteJid: ctx.message.chatId,
        id: ctx.message.quotedMessageId,
        fromMe: Boolean(ctx.message.quotedMessageFromMe),
        ...(ctx.message.isGroup && ctx.message.quotedSenderId
          ? { participant: ctx.message.quotedSenderId }
          : {}),
      };
    } else {
      targetKey = ctx.message.messageKey ?? {
        remoteJid: ctx.message.chatId,
        id: ctx.message.id,
        fromMe: ctx.message.isFromMe,
        ...(ctx.message.isGroup ? { participant: ctx.message.senderId } : {}),
      };
    }

    await ctx.gateway.sendReaction(ctx.message.chatId, targetKey, isClear ? '' : raw);
  },
};

const pollCommand: CommandHandler = {
  name: 'poll',
  description: 'Create a native WhatsApp poll (!poll Question | Opt1 | Opt2 [--multi])',
  permission: 'public',
  cooldownMs: 5000,
  async execute(ctx) {
    if (!ctx.gateway.sendPoll || !ctx.pollRepository) {
      await ctx.reply('Fitur poll tidak tersedia di gateway/repository saat ini.');
      return;
    }

    let spec: ParsedPollSpec;
    try {
      spec = parsePollInput(ctx.command.rawArgs);
    } catch (error) {
      await ctx.reply(error instanceof Error ? error.message : 'Format poll tidak valid.');
      return;
    }

    const sent = await ctx.gateway.sendPoll(ctx.message.chatId, {
      name: spec.question,
      values: spec.options,
      selectableCount: spec.selectableCount,
    });

    const shortId = randomUUID().slice(0, 8);
    await ctx.pollRepository.createPoll({
      shortId,
      chatId: sent.chatId,
      messageId: sent.messageId,
      creatorJid: sent.creatorJid,
      question: spec.question,
      options: spec.options,
      selectableCount: spec.selectableCount,
      pollEncKeyB64: sent.pollEncKeyB64,
      rawMessageJson: sent.rawMessageJson,
      createdBy: ctx.userId ?? null,
    });

    await ctx.reply(
      `Poll dibuat (ID: \`${shortId}\`). Cek hasil dengan \`${ctx.command.prefix}pollresult ${shortId}\`.`,
    );
  },
};

const pollResultCommand: CommandHandler = {
  name: 'pollresult',
  aliases: ['polls'],
  description: 'Show recent polls in this chat or detailed results for a poll ID',
  permission: 'public',
  cooldownMs: 3000,
  async execute(ctx) {
    if (!ctx.pollRepository) {
      await ctx.reply('Poll repository tidak tersedia.');
      return;
    }

    const shortId = ctx.command.args[0]?.trim();
    if (!shortId) {
      const recent = await ctx.pollRepository.listByChat(ctx.message.chatId, 5);
      if (recent.length === 0) {
        await ctx.reply('Belum ada poll yang tercatat di chat ini.');
        return;
      }
      const lines = ['*Recent Polls in This Chat*', ''];
      for (const p of recent) {
        const total = Object.values(p.votesJson).reduce(
          (acc, list) => acc + (Array.isArray(list) ? list.length : 0),
          0,
        );
        lines.push(
          `- \`${p.shortId}\` | ${p.isClosed ? 'Closed' : 'Open'} | Votes: ${total} | ${p.question}`,
        );
      }
      lines.push('');
      lines.push(`Detail: \`${ctx.command.prefix}pollresult <id>\``);
      await ctx.reply(lines.join('\n'));
      return;
    }

    const poll = await ctx.pollRepository.findByShortId(shortId);
    if (!poll || (poll.chatId !== ctx.message.chatId && !ctx.isOwner)) {
      await ctx.reply(`Poll dengan ID \`${shortId}\` tidak ditemukan di chat ini.`);
      return;
    }

    await ctx.reply(formatPollResultText(poll));
  },
};

const pollCloseCommand: CommandHandler = {
  name: 'pollclose',
  description: 'Mark a poll as closed (creator or owner)',
  permission: 'public',
  cooldownMs: 3000,
  async execute(ctx) {
    if (!ctx.pollRepository) {
      await ctx.reply('Poll repository tidak tersedia.');
      return;
    }

    const shortId = ctx.command.args[0]?.trim();
    if (!shortId) {
      await ctx.reply(`Gunakan: ${ctx.command.prefix}pollclose <short-id>`);
      return;
    }

    const poll = await ctx.pollRepository.findByShortId(shortId);
    if (!poll) {
      await ctx.reply(`Poll \`${shortId}\` tidak ditemukan.`);
      return;
    }

    const isCreator = Boolean(ctx.userId && poll.createdBy && poll.createdBy === ctx.userId);
    if (!ctx.isOwner && !isCreator) {
      await ctx.reply('Hanya pembuat poll atau owner bot yang dapat menutup poll ini.');
      return;
    }

    if (poll.isClosed) {
      await ctx.reply(`Poll \`${poll.shortId}\` sudah ditutup sebelumnya.`);
      return;
    }

    await ctx.pollRepository.closePoll(poll.shortId);
    await ctx.reply(`Poll \`${poll.shortId}\` ditandai selesai (closed).`);
  },
};

const presenceCommand: CommandHandler = {
  name: 'presence',
  description: 'Manage bot presence or check cached/subscribed presence (owner-only for JID/global)',
  permission: 'owner',
  ownerOnly: true,
  cooldownMs: 3000,
  async execute(ctx) {
    const sub = ctx.command.args[0]?.toLowerCase() ?? 'check';
    if (sub === 'check') {
      const targetJid =
        ctx.command.args[1]?.trim() ||
        ctx.message.quotedSenderId ||
        ctx.message.chatId;

      if (ctx.gateway.subscribePresence) {
        await ctx.gateway.subscribePresence(targetJid);
        await new Promise((r) => setTimeout(r, 400));
      }

      const cached = ctx.gateway.getPresence?.(targetJid) ?? null;
      if (!cached) {
        await ctx.reply(
          `Presence untuk \`${targetJid}\` belum tersedia di cache (user mungkin menyembunyikan last seen/online atau belum ada update).`,
        );
        return;
      }

      const lastSeen = cached.lastSeenMs
        ? new Date(cached.lastSeenMs).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })
        : 'hidden/unknown';
      await ctx.reply(
        [
          `*Presence Status*`,
          `- JID: \`${cached.jid}\``,
          `- State: *${cached.state}* (${cached.lastKnownPresence})`,
          `- Last Seen (WIB): ${lastSeen}`,
        ].join('\n'),
      );
      return;
    }

    const matchedState = VALID_PRESENCE_STATES.find((s) => s === sub);
    if (!matchedState) {
      await ctx.reply(
        `State tidak dikenal. Gunakan: ${ctx.command.prefix}presence [${VALID_PRESENCE_STATES.join('|')}|check [jid]]`,
      );
      return;
    }

    if (!ctx.gateway.sendPresence) {
      await ctx.reply('sendPresence tidak didukung oleh gateway saat ini.');
      return;
    }

    await ctx.gateway.sendPresence(ctx.message.chatId, matchedState);
    await ctx.reply(`Presence bot di chat ini diubah sementara menjadi *${matchedState}*.`);
  },
};

const statusMonitorCommand: CommandHandler = {
  name: 'statusmon',
  description: 'Inspect or configure WhatsApp Status monitor buffer (owner-only)',
  permission: 'owner',
  ownerOnly: true,
  cooldownMs: 2000,
  async execute(ctx) {
    const monitor = ctx.statusMonitor;
    if (!monitor) {
      await ctx.reply('StatusMonitorService tidak terkonfigurasi.');
      return;
    }

    const sub = ctx.command.args[0]?.toLowerCase() ?? 'list';
    if (sub === 'on' || sub === 'off') {
      monitor.setEnabled(sub === 'on');
      await ctx.reply(`Status monitor sekarang *${sub.toUpperCase()}*.`);
      return;
    }

    if (sub === 'autoread') {
      const mode = ctx.command.args[1]?.toLowerCase();
      if (mode !== 'on' && mode !== 'off') {
        await ctx.reply(`Gunakan: ${ctx.command.prefix}statusmon autoread [on|off]`);
        return;
      }
      monitor.setAutoRead(mode === 'on');
      await ctx.reply(`Status auto-read sekarang *${mode.toUpperCase()}*.`);
      return;
    }

    if (sub === 'clear') {
      const cleared = monitor.clear();
      await ctx.reply(`Berhasil membersihkan ${cleared} entri dari buffer status.`);
      return;
    }

    if (sub !== 'list') {
      await ctx.reply(
        `Subcommand tidak dikenal. Gunakan: ${ctx.command.prefix}statusmon [list|on|off|autoread on|off|clear]`,
      );
      return;
    }

    if (ctx.message.isGroup) {
      await ctx.reply(
        'Demi privasi, daftar status personal/grup hanya dapat dilihat melalui chat pribadi (DM) dengan bot.',
      );
      return;
    }

    const items = monitor.list(15);
    const header = [
      `*Status Monitor*`,
      `- Enabled: ${monitor.isEnabled() ? 'ON' : 'OFF'} | Auto-Read: ${monitor.isAutoReadEnabled() ? 'ON' : 'OFF'} | Buffer: ${monitor.count()}/${monitor.getBufferSize()}`,
    ];

    if (items.length === 0) {
      await ctx.reply([...header, '', '_Belum ada update status yang tercatat._'].join('\n'));
      return;
    }

    const lines = [...header, ''];
    for (let i = 0; i < items.length; i++) {
      const item = items[i]!;
      const timeStr = new Date(item.timestampMs).toLocaleTimeString('id-ID', {
        timeZone: 'Asia/Jakarta',
        hour: '2-digit',
        minute: '2-digit',
      });
      const preview = item.snippet ? ` — "${item.snippet}"` : '';
      lines.push(
        `${i + 1}. [${timeStr}] (${item.kind}/${item.contentType}) \`${item.senderDisplay}\`${preview}`,
      );
    }

    await ctx.reply(lines.join('\n'));
  },
};

export const interactionPlugin: Plugin = {
  name: 'interaction',
  version: '1.0.0',
  description: 'WhatsApp interaction controls: reactions, polls, presence, and status monitor',
  defaultEnabled: true,
  defaultConfig: {},
  commands: [
    reactCommand,
    pollCommand,
    pollResultCommand,
    pollCloseCommand,
    presenceCommand,
    statusMonitorCommand,
  ],
};

export default interactionPlugin;
