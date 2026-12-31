import type { AgentRunner } from './agent-runner.js';
import type { AIRouter } from './ai.js';
import type { AIMultimodalService } from './ai-multimodal.js';
import type { AIQuotaTracker } from './ai-session.js';
import type { MonitorFetchFn } from './automation-monitors.js';
import type { EmailService } from './email-client.js';
import type { ProgressionService } from './progression-rpg.js';
import type { WorkflowEngine } from './workflow-engine.js';
import type {
  AchievementRepository,
  AgentRunRepository,
  AIMemoryRepository,
  AIPersonaRepository,
  AfkStatusRepository,
  AutoReplyRuleRepository,
  BookmarkRepository,
  CalendarEventRepository,
  ClipboardRepository,
  ConversationRepository,
  CountdownRepository,
  DailyBriefingRepository,
  DatabaseHealthChecker,
  ExpenseRepository,
  FileVaultRepository,
  GroupSettingsRepository,
  HabitRepository,
  InventoryRepository,
  JournalRepository,
  KeywordTriggerRepository,
  KnowledgeBaseRepository,
  NoteRepository,
  PollRepository,
  PollVotesMap,
  PomodoroRepository,
  PriceMonitorRepository,
  ProgressionRepository,
  RpgRepository,
  RssSubscriptionRepository,
  ScheduledTaskRepository,
  StickerPackRepository,
  TodoRepository,
  UptimeMonitorRepository,
  UsageLogRepository,
  UserPreferenceRepository,
  UserRepository,
  VoiceNoteRepository,
  WalletRepository,
  WebChangeMonitorRepository,
  WorkflowRepository,
} from './repositories.js';
import type { StatusMonitorService } from './status-monitor.js';

export type ConnectionStatus = 'disconnected' | 'connecting' | 'open' | 'reconnecting' | 'logged_out';

export type PresenceState = 'available' | 'unavailable' | 'composing' | 'recording' | 'paused';

export interface PresenceEntry {
  jid: string;
  chatId: string;
  state: PresenceState;
  lastKnownPresence: string;
  lastSeenMs: number | null;
  updatedAtMs: number;
}

export interface MessageKeyRef {
  remoteJid: string;
  id: string;
  fromMe: boolean;
  participant?: string;
}

export interface PollCreateInput {
  name: string;
  values: string[];
  selectableCount: number;
}

export interface PollSendResult {
  messageId: string;
  chatId: string;
  creatorJid: string;
  key: MessageKeyRef;
  rawMessageJson: Record<string, unknown> | null;
  pollEncKeyB64: string | null;
}

export interface PollVoteUpdateEvent {
  pollMessageId: string;
  chatId: string;
  votes: PollVotesMap;
}

export interface ReactionEvent {
  chatId: string;
  targetMessageId: string;
  senderJid: string;
  emoji: string;
  timestampMs: number;
}

export interface GroupParticipantInfo {
  id: string;
  phoneNumber?: string | null;
  admin: 'admin' | 'superadmin' | null;
}

export interface GroupInfo {
  id: string;
  subject: string;
  description: string | null;
  ownerJid: string | null;
  creationSec: number | null;
  size: number;
  announce: boolean;
  restrict: boolean;
  participants: GroupParticipantInfo[];
}

export type GroupParticipantAction = 'add' | 'remove' | 'promote' | 'demote' | 'modify';

export interface GroupParticipantsEvent {
  chatId: string;
  actorJid: string;
  participants: string[];
  action: GroupParticipantAction;
}

export interface GroupUpdateEvent {
  chatId: string;
  subject?: string;
  description?: string;
  announce?: boolean;
  restrict?: boolean;
  actorJid?: string;
}

export interface GroupEventInput {
  name: string;
  description?: string;
  startDate: Date;
  endDate?: Date;
  locationName?: string;
}

export interface QuickReplyButton {
  id: string;
  title: string;
}

export interface QuickReplyInput {
  text: string;
  footer?: string;
  buttons: QuickReplyButton[];
}

export interface ListRowInput {
  id: string;
  title: string;
  description?: string;
}

export interface ListSectionInput {
  title?: string;
  rows: ListRowInput[];
}

export interface ListMessageInput {
  text: string;
  buttonText: string;
  title?: string;
  footer?: string;
  sections: ListSectionInput[];
}

export interface GatewayStatus {
  connection: ConnectionStatus;
  connectedAt: Date | null;
  reconnectAttempts: number;
  botJid: string | null;
  botLid?: string | null;
}

export type MediaKind = 'image' | 'sticker' | 'video' | 'audio' | 'document';

export interface DownloadedMedia {
  buffer: Buffer;
  mimeType: string;
  kind: MediaKind;
  fileName?: string;
  isAnimated?: boolean;
}

export interface NormalizedMessage {
  id: string;
  chatId: string;
  senderId: string;
  senderPhoneNumber: string | null;
  senderLid: string | null;
  senderName: string | null;
  text: string;
  isGroup: boolean;
  isFromMe: boolean;
  timestamp: number;
  hasImage?: boolean;
  hasQuotedImage?: boolean;
  hasVideoOrGif?: boolean;
  hasSticker?: boolean;
  hasAudio?: boolean;
  mediaKind?: MediaKind | null;
  downloadImage?: () => Promise<Buffer>;
  downloadMedia?: () => Promise<DownloadedMedia>;
  quotedSenderId?: string | null;
  quotedMessageId?: string | null;
  quotedMessageFromMe?: boolean | null;
  quotedText?: string | null;
  messageKey?: MessageKeyRef;
  mentionedSenderIds?: string[];
  isBotMentioned?: boolean;
}

export interface MessagingGateway {
  start(): Promise<void>;
  stop(): Promise<void>;
  sendText(
    chatId: string,
    text: string,
    replyToMessageId?: string,
    mentions?: string[],
  ): Promise<string | null>;
  sendSticker?(chatId: string, stickerBuffer: Buffer, replyToMessageId?: string): Promise<string | null>;
  sendImage?(
    chatId: string,
    imageBuffer: Buffer,
    options?: { caption?: string; replyToMessageId?: string },
  ): Promise<string | null>;
  sendVideo?(
    chatId: string,
    videoBuffer: Buffer,
    options?: { caption?: string; gifPlayback?: boolean; replyToMessageId?: string },
  ): Promise<string | null>;
  sendAudio?(
    chatId: string,
    audioBuffer: Buffer,
    options?: { mimetype?: string; ptt?: boolean; replyToMessageId?: string },
  ): Promise<string | null>;
  sendDocument?(
    chatId: string,
    docBuffer: Buffer,
    options: { mimetype: string; fileName: string; caption?: string; replyToMessageId?: string },
  ): Promise<string | null>;
  sendTyping?(chatId: string, isTyping: boolean): Promise<void>;
  sendPresence?(chatId: string, state: PresenceState): Promise<void>;
  subscribePresence?(jid: string): Promise<void>;
  getPresence?(jid: string): PresenceEntry | null;
  onPresenceUpdate?(handler: (entry: PresenceEntry) => Promise<void> | void): void;
  sendReaction?(
    chatId: string,
    targetKey: MessageKeyRef,
    emoji: string,
    options?: { groupStatus?: boolean },
  ): Promise<string | null>;
  onReaction?(handler: (event: ReactionEvent) => Promise<void> | void): void;
  sendPoll?(chatId: string, input: PollCreateInput): Promise<PollSendResult>;
  onPollVoteUpdate?(handler: (event: PollVoteUpdateEvent) => Promise<void> | void): void;
  readMessages?(keys: MessageKeyRef[]): Promise<void>;
  getGroupInfo?(chatId: string, forceRefresh?: boolean): Promise<GroupInfo | null>;
  getGroupInviteCode?(chatId: string): Promise<string | null>;
  onGroupParticipantsUpdate?(handler: (event: GroupParticipantsEvent) => Promise<void> | void): void;
  onGroupUpdate?(handler: (event: GroupUpdateEvent) => Promise<void> | void): void;
  sendGroupEvent?(chatId: string, input: GroupEventInput): Promise<string | null>;
  sendQuickReplies?(chatId: string, input: QuickReplyInput): Promise<string | null>;
  sendListMessage?(chatId: string, input: ListMessageInput): Promise<string | null>;
  onMessage(handler: (message: NormalizedMessage) => Promise<void>): void;
  onOpen?(handler: () => Promise<void> | void): void;
  getStatus(): GatewayStatus;
}

export interface ParsedCommand {
  prefix: string;
  name: string;
  args: string[];
  rawArgs: string;
}

export interface CommandLogger {
  info(obj: Record<string, unknown>, msg?: string): void;
  warn(obj: Record<string, unknown>, msg?: string): void;
  error(obj: Record<string, unknown>, msg?: string): void;
  debug(obj: Record<string, unknown>, msg?: string): void;
  child?(bindings: Record<string, unknown>): CommandLogger;
}

export type CommandPermission = 'public' | 'owner';

export type PluginStatusState = 'enabled' | 'disabled' | 'error';

export type DatabaseConnectionState = 'disabled' | 'connected' | 'error';

export interface PluginInfo {
  name: string;
  version: string;
  description: string;
  state: PluginStatusState;
  protected: boolean;
  commands: string[];
  dependencies: string[];
  lastError: string | null;
}

export interface PluginToggleResult {
  ok: boolean;
  message: string;
}

export interface PluginController {
  listPlugins(): PluginInfo[];
  enablePlugin(name: string): Promise<PluginToggleResult>;
  disablePlugin(name: string): Promise<PluginToggleResult>;
}

export interface CommandContext {
  message: NormalizedMessage;
  command: ParsedCommand;
  isOwner: boolean;
  userId?: string | null;
  startedAt: Date;
  botName: string;
  gateway: MessagingGateway;
  logger: CommandLogger;
  pluginController?: PluginController;
  listCommands?: () => readonly RegisteredCommand[];
  getDatabaseStatus?: () => Promise<DatabaseConnectionState>;
  databaseHealth?: DatabaseHealthChecker;
  aiRouter?: AIRouter;
  aiMaxHistoryMessages?: number;
  userPreferenceRepository?: UserPreferenceRepository;
  conversationRepository?: ConversationRepository;
  usageLogRepository?: UsageLogRepository;
  userRepository?: UserRepository;
  walletRepository?: WalletRepository;
  scheduledTaskRepository?: ScheduledTaskRepository;
  stickerPackRepository?: StickerPackRepository;
  uptimeMonitorRepository?: UptimeMonitorRepository;
  pollRepository?: PollRepository;
  groupSettingsRepository?: GroupSettingsRepository;
  todoRepository?: TodoRepository;
  noteRepository?: NoteRepository;
  countdownRepository?: CountdownRepository;
  pomodoroRepository?: PomodoroRepository;
  dailyBriefingRepository?: DailyBriefingRepository;
  bookmarkRepository?: BookmarkRepository;
  habitRepository?: HabitRepository;
  expenseRepository?: ExpenseRepository;
  journalRepository?: JournalRepository;
  clipboardRepository?: ClipboardRepository;
  fileVaultRepository?: FileVaultRepository;
  calendarEventRepository?: CalendarEventRepository;
  voiceNoteRepository?: VoiceNoteRepository;
  knowledgeBaseRepository?: KnowledgeBaseRepository;
  autoReplyRuleRepository?: AutoReplyRuleRepository;
  keywordTriggerRepository?: KeywordTriggerRepository;
  afkStatusRepository?: AfkStatusRepository;
  rssSubscriptionRepository?: RssSubscriptionRepository;
  webChangeMonitorRepository?: WebChangeMonitorRepository;
  priceMonitorRepository?: PriceMonitorRepository;
  emailService?: EmailService;
  monitorFetchImpl?: MonitorFetchFn;
  workflowRepository?: WorkflowRepository;
  agentRunRepository?: AgentRunRepository;
  workflowEngine?: WorkflowEngine;
  agentRunner?: AgentRunner;
  aiMemoryRepository?: AIMemoryRepository;
  aiPersonaRepository?: AIPersonaRepository;
  aiQuotaTracker?: AIQuotaTracker;
  aiMediaQuotaTracker?: AIQuotaTracker;
  aiMultiQuotaTracker?: AIQuotaTracker;
  aiMultimodalService?: AIMultimodalService;
  progressionRepository?: ProgressionRepository;
  inventoryRepository?: InventoryRepository;
  achievementRepository?: AchievementRepository;
  rpgRepository?: RpgRepository;
  progressionService?: ProgressionService;
  executeWorkflowCommand?: (commandText: string, chatId: string) => Promise<string>;
  sttConfig?: { apiKey: string; baseUrl: string };
  interactiveMessagesEnabled?: boolean;
  statusMonitor?: StatusMonitorService;
  requestRestart?: (replyChatId: string) => Promise<void>;
  react?(emoji: string): Promise<void>;
  sendPresence?(state: PresenceState): Promise<void>;
  reply(text: string): Promise<void>;
}

export interface CommandHandler {
  name: string;
  aliases?: string[];
  description: string;
  permission?: CommandPermission;
  ownerOnly?: boolean;
  groupOnly?: boolean;
  privateOnly?: boolean;
  cooldownMs?: number;
  slow?: boolean;
  execute(ctx: CommandContext): Promise<void>;
}

export interface RegisteredCommand {
  handler: CommandHandler;
  ownerKey: string;
}

export interface PluginContext {
  pluginName: string;
  config: Readonly<Record<string, unknown>>;
  logger: CommandLogger;
}

export interface Plugin {
  name: string;
  version: string;
  description: string;
  commands: readonly CommandHandler[];
  defaultEnabled: boolean;
  defaultConfig: Record<string, unknown>;
  protected?: boolean;
  dependencies?: readonly string[];
  init?(ctx: PluginContext): Promise<void> | void;
  shutdown?(): Promise<void> | void;
}

export interface MiddlewareContext extends CommandContext {
  handler: CommandHandler;
  ownerKey: string;
}

export type MiddlewareNext = () => Promise<void>;

export type Middleware = (ctx: MiddlewareContext, next: MiddlewareNext) => Promise<void>;
