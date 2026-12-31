import type { Boom } from '@hapi/boom';
import makeWASocket, {
  Browsers,
  DisconnectReason,
  downloadMediaMessage,
  fetchLatestBaileysVersion,
  getAggregateVotesInPollMessage,
  getInteractiveResponse,
  isGroupStatusMessage,
  isJidGroup,
  isJidStatusBroadcast,
  isLidUser,
  isPnUser,
  jidNormalizedUser,
  makeCacheableSignalKeyStore,
  normalizeMessageContent,
  proto,
  type ConnectionState,
  type WAMessage,
  type WAMessageKey,
  type WASocket,
} from 'baileys';
import qrcode from 'qrcode-terminal';
import type { PollRepository, PollVotesMap } from '../../core/repositories.js';
import type {
  StatusContentType,
  StatusEntryKind,
  StatusMonitorService,
} from '../../core/status-monitor.js';
import type {
  ConnectionStatus,
  DownloadedMedia,
  GatewayStatus,
  GroupEventInput,
  GroupInfo,
  GroupParticipantAction,
  GroupParticipantsEvent,
  GroupUpdateEvent,
  ListMessageInput,
  MediaKind,
  MessageKeyRef,
  MessagingGateway,
  NormalizedMessage,
  PollCreateInput,
  PollSendResult,
  PollVoteUpdateEvent,
  PresenceEntry,
  PresenceState,
  QuickReplyInput,
  ReactionEvent,
} from '../../core/types.js';
import { BoundedCache } from '../../utils/bounded-cache.js';
import type { AppLogger } from '../../utils/logger.js';
import { createWhatsAppAuthStore, type WhatsAppAuthStore } from './auth-store.js';

export interface BaileysGatewayOptions {
  botName: string;
  authDbPath: string;
  allowSelfMessages: boolean;
  reconnectBaseDelayMs: number;
  reconnectMaxDelayMs: number;
  sentMessageCacheSize: number;
  retryMessageCacheSize: number;
  markOnlineOnConnect?: boolean;
  interactiveMessagesEnabled?: boolean;
  groupMetadataCacheTtlMs?: number;
  commandPrefix?: string;
  statusMonitor?: StatusMonitorService;
  pollRepository?: PollRepository;
  logger: AppLogger;
}

export function restorePollMessageFromRecord(
  rawMessageJson: Record<string, unknown>,
  pollEncKeyB64: string | null | undefined,
): proto.Message {
  const msg = proto.Message.fromObject(rawMessageJson);
  if (pollEncKeyB64) {
    const secretBytes = Buffer.from(pollEncKeyB64, 'base64');
    if (msg.messageContextInfo) {
      msg.messageContextInfo.messageSecret = secretBytes;
    } else {
      msg.messageContextInfo = proto.MessageContextInfo.create({
        messageSecret: secretBytes,
      });
    }
  }
  return msg;
}

export function sanitizeInteractiveCommandId(
  selectedId: string | null | undefined,
  commandPrefix = '!',
): string | null {
  if (!selectedId) return null;
  const trimmed = selectedId.trim();
  if (!trimmed || trimmed.length > 128) return null;
  if (/[\r\n\0]/.test(trimmed)) return null;
  if (!trimmed.startsWith(commandPrefix)) return null;
  const afterPrefix = trimmed.slice(commandPrefix.length);
  if (!/^[a-z0-9]/i.test(afterPrefix)) return null;
  return trimmed;
}

export function extractInteractiveCommandText(
  rawMsg: WAMessage | proto.IWebMessageInfo,
  commandPrefix = '!',
): string | null {
  const parsed = getInteractiveResponse(rawMsg);
  if (parsed && 'id' in parsed && typeof parsed.id === 'string') {
    const sanitized = sanitizeInteractiveCommandId(parsed.id, commandPrefix);
    if (sanitized) return sanitized;
  }

  const content = normalizeMessageContent(rawMsg.message);
  if (!content) return null;

  const fallbackId =
    content.buttonsResponseMessage?.selectedButtonId ??
    content.listResponseMessage?.singleSelectReply?.selectedRowId ??
    content.templateButtonReplyMessage?.selectedId ??
    null;

  return sanitizeInteractiveCommandId(fallbackId, commandPrefix);
}

export function formatQuickRepliesFallbackText(input: QuickReplyInput): string {
  const lines = [input.text.trim(), ''];
  input.buttons.slice(0, 10).forEach((btn, idx) => {
    lines.push(`${idx + 1}. ${btn.title} -> \`${btn.id}\``);
  });
  if (input.footer) {
    lines.push('');
    lines.push(`_${input.footer}_`);
  }
  return lines.join('\n');
}

export function formatListFallbackText(input: ListMessageInput): string {
  const lines: string[] = [];
  if (input.title) {
    lines.push(`*${input.title}*`);
  }
  lines.push(input.text.trim());
  let index = 1;
  for (const section of input.sections) {
    if (section.title) {
      lines.push('');
      lines.push(`*${section.title}*`);
    }
    for (const row of section.rows) {
      const desc = row.description ? ` — ${row.description}` : '';
      lines.push(`${index}. ${row.title}${desc} (\`${row.id}\`)`);
      index += 1;
    }
  }
  if (input.footer) {
    lines.push('');
    lines.push(`_${input.footer}_`);
  }
  return lines.join('\n');
}

export function normalizeJidSafe(jid: string | null | undefined): string {
  if (!jid) return '';
  try {
    return jidNormalizedUser(jid);
  } catch {
    return jid;
  }
}

export function aggregateBaileysPollVotes(
  pollMessage: proto.IMessage,
  pollUpdates: NonNullable<WAMessage['pollUpdates']>,
  meId?: string,
): PollVotesMap {
  const aggregated = getAggregateVotesInPollMessage(
    { message: pollMessage, pollUpdates },
    meId ? normalizeJidSafe(meId) : undefined,
  );
  const votes: PollVotesMap = {};
  for (const item of aggregated) {
    const uniqueVoters = Array.from(
      new Set(
        item.voters
          .map((v) => normalizeJidSafe(v))
          .filter((v) => v.length > 0),
      ),
    );
    votes[item.name] = uniqueVoters;
  }
  return votes;
}

function makeMessageCacheKey(key: Pick<WAMessageKey, 'remoteJid' | 'id' | 'fromMe'>): string {
  return `${key.remoteJid ?? ''}:${key.id ?? ''}:${Boolean(key.fromMe)}`;
}

function unwrapMessageContent(message: proto.IMessage | null | undefined): proto.IMessage | null {
  let current = message ?? null;
  for (let depth = 0; depth < 5 && current; depth++) {
    if (current.ephemeralMessage?.message) {
      current = current.ephemeralMessage.message;
      continue;
    }
    if (current.viewOnceMessage?.message) {
      current = current.viewOnceMessage.message;
      continue;
    }
    if (current.viewOnceMessageV2?.message) {
      current = current.viewOnceMessageV2.message;
      continue;
    }
    if (current.documentWithCaptionMessage?.message) {
      current = current.documentWithCaptionMessage.message;
      continue;
    }
    if (current.editedMessage?.message) {
      current = current.editedMessage.message;
      continue;
    }
    break;
  }
  return current;
}

function extractMessageText(message: proto.IMessage | null | undefined): string {
  const unwrapped = unwrapMessageContent(message);
  if (!unwrapped) {
    return '';
  }

  return (
    unwrapped.conversation ??
    unwrapped.extendedTextMessage?.text ??
    unwrapped.imageMessage?.caption ??
    unwrapped.videoMessage?.caption ??
    unwrapped.documentMessage?.caption ??
    ''
  );
}

function extractTimestampMs(rawTimestamp: WAMessage['messageTimestamp']): number {
  if (typeof rawTimestamp === 'number') {
    return rawTimestamp * 1000;
  }
  if (rawTimestamp && typeof rawTimestamp === 'object' && 'toNumber' in rawTimestamp) {
    return rawTimestamp.toNumber() * 1000;
  }
  return Date.now();
}

export class BaileysGateway implements MessagingGateway {
  private readonly options: BaileysGatewayOptions;
  private readonly logger: AppLogger;
  private readonly baileysLogger: AppLogger;
  private readonly sentMessageIds: BoundedCache<string, true>;
  private readonly retryMessageCache: BoundedCache<string, proto.IMessage>;
  private readonly incomingMessageCache: BoundedCache<string, WAMessage>;
  private readonly presenceCache = new BoundedCache<string, PresenceEntry>(500);
  private readonly groupMetadataCache = new BoundedCache<
    string,
    { data: GroupInfo; expiresAt: number }
  >(200);

  private authStore: WhatsAppAuthStore | null = null;
  private sock: WASocket | null = null;
  private messageHandler: ((message: NormalizedMessage) => Promise<void>) | null = null;
  private readonly openHandlers: Array<() => Promise<void> | void> = [];
  private readonly presenceHandlers: Array<(entry: PresenceEntry) => Promise<void> | void> = [];
  private readonly reactionHandlers: Array<(event: ReactionEvent) => Promise<void> | void> = [];
  private readonly pollVoteHandlers: Array<(event: PollVoteUpdateEvent) => Promise<void> | void> = [];
  private readonly groupParticipantsHandlers: Array<
    (event: GroupParticipantsEvent) => Promise<void> | void
  > = [];
  private readonly groupUpdateHandlers: Array<(event: GroupUpdateEvent) => Promise<void> | void> = [];

  private connectionStatus: ConnectionStatus = 'disconnected';
  private connectedAt: Date | null = null;
  private reconnectAttempts = 0;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private isStopping = false;

  constructor(options: BaileysGatewayOptions) {
    this.options = options;
    this.logger = options.logger.child({ module: 'baileys-gateway' });
    this.baileysLogger = options.logger.child({ module: 'baileys-sdk' }, { level: 'warn' });
    this.sentMessageIds = new BoundedCache<string, true>(options.sentMessageCacheSize);
    this.retryMessageCache = new BoundedCache<string, proto.IMessage>(options.retryMessageCacheSize);
    this.incomingMessageCache = new BoundedCache<string, WAMessage>(options.retryMessageCacheSize);
  }

  onMessage(handler: (message: NormalizedMessage) => Promise<void>): void {
    this.messageHandler = handler;
  }

  onOpen(handler: () => Promise<void> | void): void {
    this.openHandlers.push(handler);
  }

  onPresenceUpdate(handler: (entry: PresenceEntry) => Promise<void> | void): void {
    this.presenceHandlers.push(handler);
  }

  onReaction(handler: (event: ReactionEvent) => Promise<void> | void): void {
    this.reactionHandlers.push(handler);
  }

  onPollVoteUpdate(handler: (event: PollVoteUpdateEvent) => Promise<void> | void): void {
    this.pollVoteHandlers.push(handler);
  }

  onGroupParticipantsUpdate(handler: (event: GroupParticipantsEvent) => Promise<void> | void): void {
    this.groupParticipantsHandlers.push(handler);
  }

  onGroupUpdate(handler: (event: GroupUpdateEvent) => Promise<void> | void): void {
    this.groupUpdateHandlers.push(handler);
  }

  getPresence(jid: string): PresenceEntry | null {
    const normalized = normalizeJidSafe(jid);
    return this.presenceCache.get(normalized) ?? null;
  }

  getStatus(): GatewayStatus {
    return {
      connection: this.connectionStatus,
      connectedAt: this.connectedAt,
      reconnectAttempts: this.reconnectAttempts,
      botJid: this.sock?.user?.id ?? null,
      botLid: this.sock?.user?.lid ?? null,
    };
  }

  async start(): Promise<void> {
    this.isStopping = false;
    if (!this.authStore) {
      this.authStore = await createWhatsAppAuthStore(this.options.authDbPath);
      this.logger.info({ dbPath: this.options.authDbPath }, 'SQLite auth store initialized');
    }
    await this.connectSocket();
  }

  async stop(): Promise<void> {
    this.isStopping = true;
    this.clearReconnectTimer();
    this.connectionStatus = 'disconnected';

    if (this.sock) {
      try {
        this.sock.end(undefined);
      } catch (error) {
        this.logger.warn({ err: error }, 'Error closing Baileys socket');
      }
      this.sock = null;
    }

    if (this.authStore) {
      try {
        this.authStore.close();
      } catch (error) {
        this.logger.warn({ err: error }, 'Error closing SQLite auth store');
      }
      this.authStore = null;
    }

    this.logger.info('WhatsApp gateway stopped');
  }

  async sendText(
    chatId: string,
    text: string,
    replyToMessageId?: string,
    mentions?: string[],
  ): Promise<string | null> {
    if (!this.sock || this.connectionStatus !== 'open') {
      throw new Error('WhatsApp socket is not connected');
    }

    const quotedMessage = replyToMessageId ? this.incomingMessageCache.get(replyToMessageId) : undefined;
    const sent = await this.sock.sendMessage(
      chatId,
      {
        text,
        ...(mentions && mentions.length > 0 ? { mentions } : {}),
      },
      quotedMessage ? { quoted: quotedMessage } : undefined,
    );

    const sentId = sent?.key?.id ?? null;
    if (sentId) {
      this.sentMessageIds.set(sentId, true);
      if (sent?.message) {
        this.retryMessageCache.set(makeMessageCacheKey(sent.key), sent.message);
      }
    }

    return sentId;
  }

  private recordSentMessage(sent: WAMessage | undefined): string | null {
    const sentId = sent?.key?.id ?? null;
    if (sentId) {
      this.sentMessageIds.set(sentId, true);
      if (sent?.message) {
        this.retryMessageCache.set(makeMessageCacheKey(sent.key), sent.message);
      }
    }
    return sentId;
  }

  async sendImage(
    chatId: string,
    imageBuffer: Buffer,
    options: { caption?: string; replyToMessageId?: string } = {},
  ): Promise<string | null> {
    if (!this.sock || this.connectionStatus !== 'open') {
      throw new Error('WhatsApp socket is not connected');
    }

    const quotedMessage = options.replyToMessageId
      ? this.incomingMessageCache.get(options.replyToMessageId)
      : undefined;
    const sent = await this.sock.sendMessage(
      chatId,
      { image: imageBuffer, ...(options.caption ? { caption: options.caption } : {}) },
      quotedMessage ? { quoted: quotedMessage } : undefined,
    );
    return this.recordSentMessage(sent);
  }

  async sendVideo(
    chatId: string,
    videoBuffer: Buffer,
    options: { caption?: string; gifPlayback?: boolean; replyToMessageId?: string } = {},
  ): Promise<string | null> {
    if (!this.sock || this.connectionStatus !== 'open') {
      throw new Error('WhatsApp socket is not connected');
    }

    const quotedMessage = options.replyToMessageId
      ? this.incomingMessageCache.get(options.replyToMessageId)
      : undefined;
    const sent = await this.sock.sendMessage(
      chatId,
      {
        video: videoBuffer,
        ...(options.caption ? { caption: options.caption } : {}),
        ...(options.gifPlayback !== undefined ? { gifPlayback: options.gifPlayback } : {}),
      },
      quotedMessage ? { quoted: quotedMessage } : undefined,
    );
    return this.recordSentMessage(sent);
  }

  async sendAudio(
    chatId: string,
    audioBuffer: Buffer,
    options: { mimetype?: string; ptt?: boolean; replyToMessageId?: string } = {},
  ): Promise<string | null> {
    if (!this.sock || this.connectionStatus !== 'open') {
      throw new Error('WhatsApp socket is not connected');
    }

    const quotedMessage = options.replyToMessageId
      ? this.incomingMessageCache.get(options.replyToMessageId)
      : undefined;
    const sent = await this.sock.sendMessage(
      chatId,
      {
        audio: audioBuffer,
        mimetype: options.mimetype ?? 'audio/mpeg',
        ...(options.ptt !== undefined ? { ptt: options.ptt } : {}),
      },
      quotedMessage ? { quoted: quotedMessage } : undefined,
    );
    return this.recordSentMessage(sent);
  }

  async sendDocument(
    chatId: string,
    docBuffer: Buffer,
    options: { mimetype: string; fileName: string; caption?: string; replyToMessageId?: string },
  ): Promise<string | null> {
    if (!this.sock || this.connectionStatus !== 'open') {
      throw new Error('WhatsApp socket is not connected');
    }

    const quotedMessage = options.replyToMessageId
      ? this.incomingMessageCache.get(options.replyToMessageId)
      : undefined;
    const sent = await this.sock.sendMessage(
      chatId,
      {
        document: docBuffer,
        mimetype: options.mimetype,
        fileName: options.fileName,
        ...(options.caption ? { caption: options.caption } : {}),
      },
      quotedMessage ? { quoted: quotedMessage } : undefined,
    );
    return this.recordSentMessage(sent);
  }

  async sendSticker(
    chatId: string,
    stickerBuffer: Buffer,
    replyToMessageId?: string,
  ): Promise<string | null> {
    if (!this.sock || this.connectionStatus !== 'open') {
      throw new Error('WhatsApp socket is not connected');
    }

    const quotedMessage = replyToMessageId ? this.incomingMessageCache.get(replyToMessageId) : undefined;
    const sent = await this.sock.sendMessage(
      chatId,
      { sticker: stickerBuffer },
      quotedMessage ? { quoted: quotedMessage } : undefined,
    );

    const sentId = sent?.key?.id ?? null;
    if (sentId) {
      this.sentMessageIds.set(sentId, true);
      if (sent?.message) {
        this.retryMessageCache.set(makeMessageCacheKey(sent.key), sent.message);
      }
    }

    return sentId;
  }

  async sendTyping(chatId: string, isTyping: boolean): Promise<void> {
    await this.sendPresence(chatId, isTyping ? 'composing' : 'paused');
  }

  async sendPresence(chatId: string, state: PresenceState): Promise<void> {
    if (!this.sock || this.connectionStatus !== 'open') {
      return;
    }

    try {
      await this.sock.sendPresenceUpdate(state, chatId);
    } catch (error) {
      this.logger.debug({ err: error, chatId, state }, 'Failed to update presence');
    }
  }

  async subscribePresence(jid: string): Promise<void> {
    if (!this.sock || this.connectionStatus !== 'open') {
      return;
    }
    const normalized = normalizeJidSafe(jid);
    if (!normalized) return;
    await this.sock.presenceSubscribe(normalized);
  }

  async readMessages(keys: MessageKeyRef[]): Promise<void> {
    if (!this.sock || this.connectionStatus !== 'open' || keys.length === 0) {
      return;
    }
    await this.sock.readMessages(
      keys.map((k) => ({
        remoteJid: k.remoteJid,
        id: k.id,
        fromMe: k.fromMe,
        ...(k.participant ? { participant: k.participant } : {}),
      })),
    );
  }

  async sendReaction(
    chatId: string,
    targetKey: MessageKeyRef,
    emoji: string,
    options?: { groupStatus?: boolean },
  ): Promise<string | null> {
    if (!this.sock || this.connectionStatus !== 'open') {
      throw new Error('WhatsApp socket is not connected');
    }

    const reactKey = {
      remoteJid: targetKey.remoteJid,
      id: targetKey.id,
      fromMe: targetKey.fromMe,
      ...(targetKey.participant ? { participant: targetKey.participant } : {}),
    };

    try {
      const sent = await this.sock.sendMessage(
        chatId,
        {
          react: {
            text: emoji,
            key: reactKey,
          },
        },
        options?.groupStatus ? { groupStatus: true } : undefined,
      );

      const sentId = sent?.key?.id ?? null;
      if (sentId) {
        this.sentMessageIds.set(sentId, true);
      }
      return sentId;
    } catch (error) {
      this.logger.error(
        { err: error, chatId, targetKey: reactKey, emoji },
        'Failed to send WhatsApp reaction',
      );
      throw error;
    }
  }

  async sendPoll(chatId: string, input: PollCreateInput): Promise<PollSendResult> {
    if (!this.sock || this.connectionStatus !== 'open') {
      throw new Error('WhatsApp socket is not connected');
    }

    const sent = await this.sock.sendMessage(chatId, {
      poll: {
        name: input.name,
        values: input.values,
        selectableCount: input.selectableCount,
      },
    });

    const sentId = sent?.key?.id;
    if (!sentId) {
      throw new Error('Failed to send poll: missing message ID');
    }

    this.sentMessageIds.set(sentId, true);
    if (sent.message) {
      this.retryMessageCache.set(makeMessageCacheKey(sent.key), sent.message);
    }

    const secret = sent.message?.messageContextInfo?.messageSecret;
    const pollEncKeyB64 = secret ? Buffer.from(secret).toString('base64') : null;
    const rawMessageJson = sent.message
      ? (proto.Message.toObject(proto.Message.create(sent.message)) as Record<string, unknown>)
      : null;

    const creatorJid = normalizeJidSafe(this.sock.user?.id ?? sent.key.participant ?? chatId);

    return {
      messageId: sentId,
      chatId,
      creatorJid,
      key: {
        remoteJid: sent.key.remoteJid ?? chatId,
        id: sentId,
        fromMe: Boolean(sent.key.fromMe ?? true),
        ...(sent.key.participant ? { participant: sent.key.participant } : {}),
      },
      rawMessageJson,
      pollEncKeyB64,
    };
  }

  async getGroupInfo(chatId: string, forceRefresh = false): Promise<GroupInfo | null> {
    if (!isJidGroup(chatId)) {
      return null;
    }

    const now = Date.now();
    const ttlMs = this.options.groupMetadataCacheTtlMs ?? 300_000;
    if (!forceRefresh) {
      const cached = this.groupMetadataCache.get(chatId);
      if (cached && cached.expiresAt > now) {
        return cached.data;
      }
    }

    if (!this.sock || this.connectionStatus !== 'open') {
      return null;
    }

    const meta = await this.sock.groupMetadata(chatId);
    const info: GroupInfo = {
      id: meta.id,
      subject: meta.subject,
      description: meta.desc ?? null,
      ownerJid: meta.owner ? normalizeJidSafe(meta.owner) : null,
      creationSec: typeof meta.creation === 'number' ? meta.creation : null,
      size: typeof meta.size === 'number' ? meta.size : meta.participants.length,
      announce: Boolean(meta.announce),
      restrict: Boolean(meta.restrict),
      participants: meta.participants.map((p) => ({
        id: normalizeJidSafe(p.id),
        phoneNumber: p.phoneNumber ?? null,
        admin: p.admin ?? (p.isSuperAdmin ? 'superadmin' : p.isAdmin ? 'admin' : null),
      })),
    };

    this.groupMetadataCache.set(chatId, {
      data: info,
      expiresAt: now + ttlMs,
    });
    return info;
  }

  async getGroupInviteCode(chatId: string): Promise<string | null> {
    if (!this.sock || this.connectionStatus !== 'open') {
      throw new Error('WhatsApp socket is not connected');
    }
    const code = await this.sock.groupInviteCode(chatId);
    return code ?? null;
  }

  async sendGroupEvent(chatId: string, input: GroupEventInput): Promise<string | null> {
    if (!this.sock || this.connectionStatus !== 'open') {
      throw new Error('WhatsApp socket is not connected');
    }

    const sent = await this.sock.sendMessage(chatId, {
      event: {
        name: input.name,
        ...(input.description ? { description: input.description } : {}),
        startDate: input.startDate,
        ...(input.endDate ? { endDate: input.endDate } : {}),
        ...(input.locationName ? { location: { name: input.locationName } } : {}),
      },
    });

    const sentId = sent?.key?.id ?? null;
    if (sentId) {
      this.sentMessageIds.set(sentId, true);
    }
    return sentId;
  }

  async sendQuickReplies(chatId: string, input: QuickReplyInput): Promise<string | null> {
    if (!this.sock || this.connectionStatus !== 'open') {
      throw new Error('WhatsApp socket is not connected');
    }

    const safeButtons = input.buttons.slice(0, 10);
    if (this.options.interactiveMessagesEnabled !== false && safeButtons.length > 0) {
      try {
        const sent = await this.sock.sendMessage(chatId, {
          replyButtons: {
            body: input.text,
            ...(input.footer ? { footer: input.footer } : {}),
            buttons: safeButtons.map((b) => ({ id: b.id, text: b.title })),
          },
        });
        const sentId = sent?.key?.id ?? null;
        if (sentId) {
          this.sentMessageIds.set(sentId, true);
        }
        return sentId;
      } catch (error) {
        this.logger.warn(
          { err: error, chatId },
          'Failed to send quick replies, falling back to numbered text',
        );
      }
    }

    return this.sendText(chatId, formatQuickRepliesFallbackText({ ...input, buttons: safeButtons }));
  }

  async sendListMessage(chatId: string, input: ListMessageInput): Promise<string | null> {
    if (!this.sock || this.connectionStatus !== 'open') {
      throw new Error('WhatsApp socket is not connected');
    }

    if (this.options.interactiveMessagesEnabled !== false && input.sections.length > 0) {
      try {
        const sent = await this.sock.sendMessage(chatId, {
          list: {
            body: input.text,
            buttonText: input.buttonText,
            ...(input.title ? { title: input.title } : {}),
            ...(input.footer ? { footer: input.footer } : {}),
            sections: input.sections.map((s) => ({
              ...(s.title ? { title: s.title } : {}),
              rows: s.rows.map((r) => ({
                id: r.id,
                title: r.title,
                ...(r.description ? { description: r.description } : {}),
              })),
            })),
          },
        });
        const sentId = sent?.key?.id ?? null;
        if (sentId) {
          this.sentMessageIds.set(sentId, true);
        }
        return sentId;
      } catch (error) {
        this.logger.warn(
          { err: error, chatId },
          'Failed to send list message, falling back to numbered text',
        );
      }
    }

    return this.sendText(chatId, formatListFallbackText(input));
  }

  private async connectSocket(): Promise<void> {
    if (this.isStopping || !this.authStore) {
      return;
    }

    this.connectionStatus = 'connecting';

    let version: [number, number, number] | undefined;
    try {
      const latest = await fetchLatestBaileysVersion();
      version = latest.version;
      this.logger.debug({ version, isLatest: latest.isLatest }, 'Fetched Baileys WA Web version');
    } catch (error) {
      this.logger.warn({ err: error }, 'Failed to fetch latest WA Web version, using Baileys default');
    }

    const sock = makeWASocket({
      ...(version ? { version } : {}),
      auth: {
        creds: this.authStore.state.creds,
        keys: makeCacheableSignalKeyStore(this.authStore.state.keys, this.baileysLogger),
      },
      logger: this.baileysLogger,
      browser: Browsers.ubuntu(this.options.botName),
      markOnlineOnConnect: this.options.markOnlineOnConnect ?? false,
      syncFullHistory: false,
      getMessage: async (key) => {
        const cached = this.retryMessageCache.get(makeMessageCacheKey(key));
        if (cached) {
          return cached;
        }
        if (key.id && this.options.pollRepository) {
          try {
            const poll = await this.options.pollRepository.findByMessageId(key.id);
            if (poll?.rawMessageJson) {
              return restorePollMessageFromRecord(poll.rawMessageJson, poll.pollEncKeyB64);
            }
          } catch (error) {
            this.logger.debug({ err: error, messageId: key.id }, 'Failed to load poll message for getMessage');
          }
        }
        return undefined;
      },
    });

    this.sock = sock;

    sock.ev.on('creds.update', async () => {
      try {
        await this.authStore?.saveCreds();
      } catch (error) {
        this.logger.error({ err: error }, 'Failed to persist updated credentials');
      }
    });

    sock.ev.on('connection.update', (update) => {
      this.handleConnectionUpdate(sock, update);
    });

    sock.ev.on('messages.upsert', async (upsert) => {
      if (upsert.type !== 'notify') {
        return;
      }

      for (const rawMsg of upsert.messages) {
        await this.handleIncomingMessage(sock, rawMsg);
      }
    });

    sock.ev.on('presence.update', (update) => {
      const nowMs = Date.now();
      for (const [participant, data] of Object.entries(update.presences ?? {})) {
        const normalizedJid = normalizeJidSafe(participant);
        if (!normalizedJid) continue;
        const rawPresence = data.lastKnownPresence ?? 'unavailable';
        const state: PresenceState =
          rawPresence === 'available' ||
          rawPresence === 'unavailable' ||
          rawPresence === 'composing' ||
          rawPresence === 'recording' ||
          rawPresence === 'paused'
            ? rawPresence
            : 'unavailable';

        const entry: PresenceEntry = {
          jid: normalizedJid,
          chatId: update.id,
          state,
          lastKnownPresence: rawPresence,
          lastSeenMs: typeof data.lastSeen === 'number' ? data.lastSeen * 1000 : null,
          updatedAtMs: nowMs,
        };
        this.presenceCache.set(normalizedJid, entry);
        for (const handler of this.presenceHandlers) {
          void Promise.resolve(handler(entry)).catch(() => {});
        }
      }
    });

    sock.ev.on('messages.reaction', (reactions) => {
      for (const item of reactions) {
        const chatId = item.key.remoteJid ?? '';
        const targetMessageId = item.key.id ?? '';
        const senderJid = normalizeJidSafe(
          item.reaction.key?.participant ?? item.reaction.key?.remoteJid ?? '',
        );
        const event: ReactionEvent = {
          chatId,
          targetMessageId,
          senderJid,
          emoji: item.reaction.text ?? '',
          timestampMs: Date.now(),
        };
        for (const handler of this.reactionHandlers) {
          void Promise.resolve(handler(event)).catch(() => {});
        }
      }
    });

    sock.ev.on('messages.update', async (updates) => {
      for (const item of updates) {
        const pollUpdates = item.update.pollUpdates;
        if (!pollUpdates?.length || !item.key.id) {
          continue;
        }
        try {
          let pollMessage =
            this.retryMessageCache.get(makeMessageCacheKey(item.key)) ??
            this.incomingMessageCache.get(item.key.id)?.message;

          if (!pollMessage && this.options.pollRepository) {
            const stored = await this.options.pollRepository.findByMessageId(item.key.id);
            if (stored?.rawMessageJson) {
              pollMessage = restorePollMessageFromRecord(
                stored.rawMessageJson,
                stored.pollEncKeyB64,
              );
            }
          }

          if (!pollMessage) {
            continue;
          }

          const votes = aggregateBaileysPollVotes(
            pollMessage,
            pollUpdates,
            sock.user?.id,
          );

          if (this.options.pollRepository) {
            await this.options.pollRepository.updateVotes(item.key.id, votes);
          }

          const event: PollVoteUpdateEvent = {
            pollMessageId: item.key.id,
            chatId: item.key.remoteJid ?? '',
            votes,
          };
          for (const handler of this.pollVoteHandlers) {
            void Promise.resolve(handler(event)).catch(() => {});
          }
        } catch (error) {
          this.logger.debug(
            { err: error, pollMessageId: item.key.id },
            'Failed to aggregate poll vote update',
          );
        }
      }
    });

    sock.ev.on('group-participants.update', (update) => {
      this.groupMetadataCache.delete(update.id);
      const participants = (update.participants ?? []).map((p) =>
        normalizeJidSafe(typeof p === 'string' ? p : p.id),
      ).filter((j) => j.length > 0);
      const event: GroupParticipantsEvent = {
        chatId: update.id,
        actorJid: normalizeJidSafe(update.author),
        participants,
        action: update.action as GroupParticipantAction,
      };
      for (const handler of this.groupParticipantsHandlers) {
        void Promise.resolve(handler(event)).catch((err) => {
          this.logger.debug({ err, chatId: update.id }, 'Error in groupParticipantsHandler');
        });
      }
    });

    sock.ev.on('groups.update', (updates) => {
      for (const u of updates) {
        if (!u.id) continue;
        this.groupMetadataCache.delete(u.id);
        const event: GroupUpdateEvent = {
          chatId: u.id,
          ...(u.subject !== undefined ? { subject: u.subject } : {}),
          ...(u.desc !== undefined ? { description: u.desc } : {}),
          ...(u.announce !== undefined ? { announce: u.announce } : {}),
          ...(u.restrict !== undefined ? { restrict: u.restrict } : {}),
          ...(u.author ? { actorJid: normalizeJidSafe(u.author) } : {}),
        };
        for (const handler of this.groupUpdateHandlers) {
          void Promise.resolve(handler(event)).catch((err) => {
            this.logger.debug({ err, chatId: u.id }, 'Error in groupUpdateHandler');
          });
        }
      }
    });
  }

  private handleConnectionUpdate(sock: WASocket, update: Partial<ConnectionState>): void {
    if (sock !== this.sock) {
      return;
    }

    if (update.qr) {
      this.logger.info('Scan the QR code below with WhatsApp (Linked Devices):');
      qrcode.generate(update.qr, { small: true });
    }

    if (update.connection === 'open') {
      this.clearReconnectTimer();
      this.reconnectAttempts = 0;
      this.connectedAt = new Date();
      this.connectionStatus = 'open';
      this.logger.info({ botJid: sock.user?.id }, 'WhatsApp connection opened');
      for (const handler of this.openHandlers) {
        void Promise.resolve(handler()).catch((error) => {
          this.logger.error({ err: error }, 'Error in gateway onOpen handler');
        });
      }
      return;
    }

    if (update.connection === 'close') {
      this.connectedAt = null;

      if (this.isStopping) {
        this.connectionStatus = 'disconnected';
        return;
      }

      const statusCode = (update.lastDisconnect?.error as Boom | undefined)?.output?.statusCode;
      if (statusCode === DisconnectReason.loggedOut) {
        this.connectionStatus = 'logged_out';
        this.clearReconnectTimer();
        this.logger.fatal(
          { statusCode, dbPath: this.options.authDbPath },
          'WhatsApp session logged out (401). Delete the SQLite auth database and restart to pair again.',
        );
        return;
      }

      this.logger.warn(
        { statusCode, err: update.lastDisconnect?.error },
        'WhatsApp connection closed; scheduling reconnect',
      );
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect(): void {
    if (this.isStopping || this.reconnectTimer !== null) {
      return;
    }

    this.connectionStatus = 'reconnecting';
    const exponent = Math.min(this.reconnectAttempts, 10);
    const exponentialDelay = Math.min(
      this.options.reconnectMaxDelayMs,
      this.options.reconnectBaseDelayMs * 2 ** exponent,
    );
    const jitter = Math.floor(Math.random() * 1000);
    const delayMs = exponentialDelay + jitter;
    this.reconnectAttempts += 1;

    this.logger.info(
      { attempt: this.reconnectAttempts, delayMs },
      'Waiting before reconnecting to WhatsApp',
    );

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.isStopping) {
        return;
      }
      void this.connectSocket().catch((error) => {
        this.logger.error({ err: error }, 'Reconnect attempt failed');
        this.scheduleReconnect();
      });
    }, delayMs);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private async handleIncomingMessage(sock: WASocket, rawMsg: WAMessage): Promise<void> {
    try {
      const chatId = rawMsg.key.remoteJid;
      if (!chatId) {
        return;
      }

      const isStatusBroadcast = Boolean(isJidStatusBroadcast(chatId) || chatId === 'status@broadcast');
      const isGrpStatus = Boolean(rawMsg.isGroupStatus || isGroupStatusMessage(rawMsg));
      if (isStatusBroadcast || isGrpStatus || rawMsg.statusKind) {
        await this.handleStatusMessage(sock, rawMsg, isGrpStatus);
        return;
      }

      const messageId = rawMsg.key.id;
      if (!messageId || !rawMsg.message) {
        return;
      }

      if (this.sentMessageIds.has(messageId)) {
        return;
      }

      const isFromMe = Boolean(rawMsg.key.fromMe);
      if (!this.options.allowSelfMessages && isFromMe) {
        return;
      }

      this.incomingMessageCache.set(messageId, rawMsg);
      this.retryMessageCache.set(makeMessageCacheKey(rawMsg.key), rawMsg.message);

      const rawText = extractMessageText(rawMsg.message);
      const interactiveCommand = !rawText.trim()
        ? extractInteractiveCommandText(rawMsg, this.options.commandPrefix ?? '!')
        : null;
      const text = rawText.trim() ? rawText : (interactiveCommand ?? '');
      if (!text.trim()) {
        return;
      }

      const isGroup = Boolean(isJidGroup(chatId));
      const senderId = isGroup ? (rawMsg.key.participant ?? chatId) : chatId;
      const altSenderId = isGroup ? rawMsg.key.participantAlt : rawMsg.key.remoteJidAlt;

      const { senderPhoneNumber, senderLid } = await this.resolveSenderIdentities(
        sock,
        senderId,
        altSenderId,
      );

      const unwrapped = unwrapMessageContent(rawMsg.message);
      const contextInfo =
        unwrapped?.extendedTextMessage?.contextInfo ??
        unwrapped?.imageMessage?.contextInfo ??
        unwrapped?.videoMessage?.contextInfo ??
        unwrapped?.audioMessage?.contextInfo ??
        unwrapped?.documentMessage?.contextInfo ??
        unwrapped?.stickerMessage?.contextInfo;
      const quotedRaw = contextInfo?.quotedMessage;
      const quotedUnwrapped = unwrapMessageContent(quotedRaw);
      const hasImage = Boolean(unwrapped?.imageMessage);
      const hasQuotedImage = Boolean(quotedUnwrapped?.imageMessage);
      const hasVideoOrGif = Boolean(unwrapped?.videoMessage || quotedUnwrapped?.videoMessage);
      const hasSticker = Boolean(unwrapped?.stickerMessage || quotedUnwrapped?.stickerMessage);
      const hasAudio = Boolean(unwrapped?.audioMessage || quotedUnwrapped?.audioMessage);
      const quotedSenderId = contextInfo?.participant ?? null;
      const quotedMessageId = contextInfo?.stanzaId ?? null;
      const quotedText = quotedRaw ? extractMessageText(quotedRaw).trim() || null : null;
      const botPnNormalized = normalizeJidSafe(sock.user?.id);
      const botLidNormalized = normalizeJidSafe(sock.user?.lid);
      const quotedNormalized = normalizeJidSafe(quotedSenderId);
      const quotedMessageFromMe =
        quotedMessageId !== null &&
        quotedNormalized.length > 0 &&
        (quotedNormalized === botPnNormalized || quotedNormalized === botLidNormalized);
      const mentionedSenderIds = (contextInfo?.mentionedJid ?? []).filter(
        (jid): jid is string => typeof jid === 'string' && jid.length > 0,
      );
      const isBotMentioned = mentionedSenderIds.some((jid) => {
        const normalized = normalizeJidSafe(jid);
        return (
          normalized.length > 0 &&
          (normalized === botPnNormalized || normalized === botLidNormalized)
        );
      });

      const MAX_IMAGE_OR_STICKER_BYTES = 10 * 1024 * 1024;
      const MAX_AV_BYTES = 25 * 1024 * 1024;

      const mediaDescriptor: {
        kind: MediaKind;
        mimeType: string;
        fileLength: number;
        maxBytes: number;
        fileName?: string;
        isAnimated?: boolean;
        targetMessage: WAMessage;
      } | null = (() => {
        if (unwrapped?.imageMessage) {
          return {
            kind: 'image' as MediaKind,
            mimeType: unwrapped.imageMessage.mimetype ?? 'image/jpeg',
            fileLength: Number(unwrapped.imageMessage.fileLength ?? 0),
            maxBytes: MAX_IMAGE_OR_STICKER_BYTES,
            targetMessage: rawMsg,
          };
        }
        if (unwrapped?.videoMessage) {
          return {
            kind: 'video' as MediaKind,
            mimeType: unwrapped.videoMessage.mimetype ?? 'video/mp4',
            fileLength: Number(unwrapped.videoMessage.fileLength ?? 0),
            maxBytes: MAX_AV_BYTES,
            isAnimated: Boolean(unwrapped.videoMessage.gifPlayback),
            targetMessage: rawMsg,
          };
        }
        if (unwrapped?.audioMessage) {
          return {
            kind: 'audio' as MediaKind,
            mimeType: unwrapped.audioMessage.mimetype ?? 'audio/ogg',
            fileLength: Number(unwrapped.audioMessage.fileLength ?? 0),
            maxBytes: MAX_AV_BYTES,
            targetMessage: rawMsg,
          };
        }
        if (unwrapped?.documentMessage) {
          return {
            kind: 'document' as MediaKind,
            mimeType: unwrapped.documentMessage.mimetype ?? 'application/octet-stream',
            fileLength: Number(unwrapped.documentMessage.fileLength ?? 0),
            maxBytes: MAX_AV_BYTES,
            ...(unwrapped.documentMessage.fileName
              ? { fileName: unwrapped.documentMessage.fileName }
              : {}),
            targetMessage: rawMsg,
          };
        }
        if (quotedUnwrapped?.imageMessage) {
          return {
            kind: 'image' as MediaKind,
            mimeType: quotedUnwrapped.imageMessage.mimetype ?? 'image/jpeg',
            fileLength: Number(quotedUnwrapped.imageMessage.fileLength ?? 0),
            maxBytes: MAX_IMAGE_OR_STICKER_BYTES,
            targetMessage: { key: rawMsg.key, message: { imageMessage: quotedUnwrapped.imageMessage } },
          };
        }
        if (quotedUnwrapped?.stickerMessage) {
          return {
            kind: 'sticker' as MediaKind,
            mimeType: quotedUnwrapped.stickerMessage.mimetype ?? 'image/webp',
            fileLength: Number(quotedUnwrapped.stickerMessage.fileLength ?? 0),
            maxBytes: MAX_IMAGE_OR_STICKER_BYTES,
            isAnimated: Boolean(quotedUnwrapped.stickerMessage.isAnimated),
            targetMessage: { key: rawMsg.key, message: { stickerMessage: quotedUnwrapped.stickerMessage } },
          };
        }
        if (quotedUnwrapped?.videoMessage) {
          return {
            kind: 'video' as MediaKind,
            mimeType: quotedUnwrapped.videoMessage.mimetype ?? 'video/mp4',
            fileLength: Number(quotedUnwrapped.videoMessage.fileLength ?? 0),
            maxBytes: MAX_AV_BYTES,
            isAnimated: Boolean(quotedUnwrapped.videoMessage.gifPlayback),
            targetMessage: { key: rawMsg.key, message: { videoMessage: quotedUnwrapped.videoMessage } },
          };
        }
        if (quotedUnwrapped?.audioMessage) {
          return {
            kind: 'audio' as MediaKind,
            mimeType: quotedUnwrapped.audioMessage.mimetype ?? 'audio/ogg',
            fileLength: Number(quotedUnwrapped.audioMessage.fileLength ?? 0),
            maxBytes: MAX_AV_BYTES,
            targetMessage: { key: rawMsg.key, message: { audioMessage: quotedUnwrapped.audioMessage } },
          };
        }
        if (quotedUnwrapped?.documentMessage) {
          return {
            kind: 'document' as MediaKind,
            mimeType: quotedUnwrapped.documentMessage.mimetype ?? 'application/octet-stream',
            fileLength: Number(quotedUnwrapped.documentMessage.fileLength ?? 0),
            maxBytes: MAX_AV_BYTES,
            ...(quotedUnwrapped.documentMessage.fileName
              ? { fileName: quotedUnwrapped.documentMessage.fileName }
              : {}),
            targetMessage: { key: rawMsg.key, message: { documentMessage: quotedUnwrapped.documentMessage } },
          };
        }
        return null;
      })();

      const downloadMedia = mediaDescriptor
        ? async (): Promise<DownloadedMedia> => {
            const limitMb = Math.round(mediaDescriptor.maxBytes / (1024 * 1024));
            if (mediaDescriptor.fileLength > mediaDescriptor.maxBytes) {
              throw new Error(`Media exceeds maximum allowed size of ${limitMb} MB`);
            }
            const buffer = await downloadMediaMessage(
              mediaDescriptor.targetMessage,
              'buffer',
              {},
              {
                logger: this.baileysLogger,
                reuploadRequest: sock.updateMediaMessage,
              },
            );
            if (buffer.byteLength > mediaDescriptor.maxBytes) {
              throw new Error(`Downloaded media exceeds maximum allowed size of ${limitMb} MB`);
            }
            return {
              buffer,
              mimeType: mediaDescriptor.mimeType,
              kind: mediaDescriptor.kind,
              ...(mediaDescriptor.fileName ? { fileName: mediaDescriptor.fileName } : {}),
              ...(mediaDescriptor.isAnimated !== undefined
                ? { isAnimated: mediaDescriptor.isAnimated }
                : {}),
            };
          }
        : undefined;

      const downloadImage =
        hasImage || hasQuotedImage
          ? async (): Promise<Buffer> => {
              if (!downloadMedia) {
                throw new Error('No image available to download');
              }
              const media = await downloadMedia();
              if (media.kind !== 'image') {
                throw new Error('Message does not contain an image');
              }
              return media.buffer;
            }
          : undefined;

      const normalized: NormalizedMessage = {
        id: messageId,
        chatId,
        senderId,
        senderPhoneNumber,
        senderLid,
        senderName: rawMsg.pushName ?? null,
        text,
        isGroup,
        isFromMe,
        timestamp: extractTimestampMs(rawMsg.messageTimestamp),
        hasImage,
        hasQuotedImage,
        hasVideoOrGif,
        hasSticker,
        hasAudio,
        mediaKind: mediaDescriptor?.kind ?? null,
        quotedSenderId,
        quotedMessageId,
        quotedMessageFromMe,
        quotedText,
        messageKey: {
          remoteJid: chatId,
          id: messageId,
          fromMe: isFromMe,
          ...(isGroup && senderId ? { participant: senderId } : {}),
        },
        mentionedSenderIds,
        isBotMentioned,
        ...(downloadImage ? { downloadImage } : {}),
        ...(downloadMedia ? { downloadMedia } : {}),
      };

      if (this.messageHandler) {
        await this.messageHandler(normalized);
      }
    } catch (error) {
      this.logger.error(
        { err: error, messageId: rawMsg.key?.id, chatId: rawMsg.key?.remoteJid },
        'Failed to process incoming WhatsApp message',
      );
    }
  }

  private async handleStatusMessage(
    sock: WASocket,
    rawMsg: WAMessage,
    isGroupStatus: boolean,
  ): Promise<void> {
    const monitor = this.options.statusMonitor;
    if (!monitor || !monitor.isEnabled()) {
      return;
    }

    const messageId = rawMsg.key.id;
    const chatId = rawMsg.key.remoteJid ?? 'status@broadcast';
    if (!messageId) {
      return;
    }

    const baseContent = normalizeMessageContent(rawMsg.message);
    const innerContent = baseContent?.groupStatusMessageV2?.message
      ? normalizeMessageContent(baseContent.groupStatusMessageV2.message)
      : baseContent;

    const kind: StatusEntryKind =
      rawMsg.statusKind ?? (isGroupStatus ? 'group' : 'personal');

    const contentType: StatusContentType = innerContent?.imageMessage
      ? 'image'
      : innerContent?.videoMessage
        ? 'video'
        : innerContent?.audioMessage
          ? 'audio'
          : extractMessageText(innerContent).trim().length > 0
            ? 'text'
            : 'other';

    const snippet = extractMessageText(innerContent).trim();
    const senderRaw = rawMsg.key.participant ?? rawMsg.key.participantAlt ?? rawMsg.key.remoteJidAlt ?? chatId;
    const senderJid = normalizeJidSafe(senderRaw);

    monitor.recordStatus({
      id: messageId,
      senderJid,
      chatId,
      kind,
      contentType,
      snippet,
      timestampMs: extractTimestampMs(rawMsg.messageTimestamp),
    });

    if (monitor.isAutoReadEnabled()) {
      try {
        await sock.readMessages([rawMsg.key]);
      } catch (error) {
        this.logger.debug({ err: error, messageId }, 'Failed to auto-read status');
      }
    }
  }

  private async resolveSenderIdentities(
    sock: WASocket,
    senderId: string,
    altSenderId: string | undefined,
  ): Promise<{ senderPhoneNumber: string | null; senderLid: string | null }> {
    let pnJid: string | null = null;
    let lidJid: string | null = null;

    for (const candidate of [senderId, altSenderId]) {
      if (!candidate) {
        continue;
      }
      if (!pnJid && isPnUser(candidate)) {
        pnJid = candidate;
      }
      if (!lidJid && isLidUser(candidate)) {
        lidJid = candidate;
      }
    }

    if (!pnJid && lidJid) {
      try {
        const mappedPn = await sock.signalRepository.lidMapping.getPNForLID(lidJid);
        if (mappedPn && isPnUser(mappedPn)) {
          pnJid = mappedPn;
        }
      } catch (error) {
        this.logger.debug({ err: error, lidJid }, 'Failed to resolve PN from LID mapping');
      }
    }

    const senderPhoneNumber = pnJid ? (jidNormalizedUser(pnJid).split('@')[0] ?? null) : null;
    const senderLid = lidJid ? (jidNormalizedUser(lidJid).split('@')[0] ?? null) : null;

    return { senderPhoneNumber, senderLid };
  }
}
