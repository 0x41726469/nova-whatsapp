import type { AgentRunner } from './agent-runner.js';
import type { AIRouter } from './ai.js';
import type { AIMultimodalService } from './ai-multimodal.js';
import type { AIQuotaTracker } from './ai-session.js';
import type { AutomationEngine } from './automation-engine.js';
import type { MonitorFetchFn } from './automation-monitors.js';
import type { EmailService } from './email-client.js';
import type { ErrorNotifier } from './error-notifier.js';
import { ProgressionService } from './progression-rpg.js';
import type { WorkflowEngine } from './workflow-engine.js';
import { BoundedCache } from '../utils/bounded-cache.js';
import { parseCommand } from './command-parser.js';
import type { CommandRegistry } from './command-registry.js';
import { buildFeatureCatalogPrompt } from './feature-catalog.js';
import { runMiddlewarePipeline } from './middleware.js';
import {
  buildSafeCommandFromIntent,
  ChatAccessControl,
  classifyChatIntent,
  extractDayPartReply,
  formatChatModeErrorReply,
  isBotTargetedInGroup,
} from './natural-chat.js';
import type { OwnerAuthService } from './owner-auth.js';
import { redactSecrets } from '../utils/log-buffer.js';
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
import type {
  CommandLogger,
  MessagingGateway,
  Middleware,
  MiddlewareContext,
  NormalizedMessage,
  ParsedCommand,
  PluginController,
  PresenceState,
} from './types.js';

export interface MessageHandlerOptions {
  prefix: string;
  botName: string;
  startedAt: Date;
  allowSelfMessages: boolean;
  dedupCacheSize: number;
  allowedGroupIds?: readonly string[];
  allowedDmNumbers?: readonly string[];
  chatModeEnabled?: boolean;
  gateway: MessagingGateway;
  ownerAuth: OwnerAuthService;
  registry: CommandRegistry;
  middlewares?: readonly Middleware[];
  pluginController?: PluginController;
  userRepository?: UserRepository;
  usageLogRepository?: UsageLogRepository;
  userPreferenceRepository?: UserPreferenceRepository;
  conversationRepository?: ConversationRepository;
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
  automationEngine?: AutomationEngine;
  sttConfig?: { apiKey: string; baseUrl: string };
  interactiveMessagesEnabled?: boolean;
  statusMonitor?: StatusMonitorService;
  autoTypingIndicator?: boolean;
  databaseHealth?: DatabaseHealthChecker;
  aiRouter?: AIRouter;
  aiMaxHistoryMessages?: number;
  errorNotifier?: ErrorNotifier;
  requestRestart?: (replyChatId: string) => Promise<void>;
  logger: CommandLogger;
}

export class MessageHandler {
  private readonly prefix: string;
  private readonly botName: string;
  private readonly startedAt: Date;
  private readonly allowSelfMessages: boolean;
  private readonly dedupCache: BoundedCache<string, true>;
  private readonly accessControl: ChatAccessControl | undefined;
  private readonly chatModeEnabled: boolean;
  private readonly inFlightChatUsers = new Set<string>();
  private readonly pendingReminders = new BoundedCache<
    string,
    { whenExpr: string; text: string; expiresAt: number }
  >(200);
  private readonly gateway: MessagingGateway;
  private readonly ownerAuth: OwnerAuthService;
  private readonly registry: CommandRegistry;
  private readonly middlewares: readonly Middleware[];
  private readonly pluginController: PluginController | undefined;
  private readonly userRepository: UserRepository | undefined;
  private readonly usageLogRepository: UsageLogRepository | undefined;
  private readonly userPreferenceRepository: UserPreferenceRepository | undefined;
  private readonly conversationRepository: ConversationRepository | undefined;
  private readonly walletRepository: WalletRepository | undefined;
  private readonly scheduledTaskRepository: ScheduledTaskRepository | undefined;
  private readonly stickerPackRepository: StickerPackRepository | undefined;
  private readonly uptimeMonitorRepository: UptimeMonitorRepository | undefined;
  private readonly pollRepository: PollRepository | undefined;
  private readonly groupSettingsRepository: GroupSettingsRepository | undefined;
  private readonly todoRepository: TodoRepository | undefined;
  private readonly noteRepository: NoteRepository | undefined;
  private readonly countdownRepository: CountdownRepository | undefined;
  private readonly pomodoroRepository: PomodoroRepository | undefined;
  private readonly dailyBriefingRepository: DailyBriefingRepository | undefined;
  private readonly bookmarkRepository: BookmarkRepository | undefined;
  private readonly habitRepository: HabitRepository | undefined;
  private readonly expenseRepository: ExpenseRepository | undefined;
  private readonly journalRepository: JournalRepository | undefined;
  private readonly clipboardRepository: ClipboardRepository | undefined;
  private readonly fileVaultRepository: FileVaultRepository | undefined;
  private readonly calendarEventRepository: CalendarEventRepository | undefined;
  private readonly voiceNoteRepository: VoiceNoteRepository | undefined;
  private readonly knowledgeBaseRepository: KnowledgeBaseRepository | undefined;
  private readonly autoReplyRuleRepository: AutoReplyRuleRepository | undefined;
  private readonly keywordTriggerRepository: KeywordTriggerRepository | undefined;
  private readonly afkStatusRepository: AfkStatusRepository | undefined;
  private readonly rssSubscriptionRepository: RssSubscriptionRepository | undefined;
  private readonly webChangeMonitorRepository: WebChangeMonitorRepository | undefined;
  private readonly priceMonitorRepository: PriceMonitorRepository | undefined;
  private readonly emailService: EmailService | undefined;
  private readonly monitorFetchImpl: MonitorFetchFn | undefined;
  private readonly workflowRepository: WorkflowRepository | undefined;
  private readonly agentRunRepository: AgentRunRepository | undefined;
  private readonly workflowEngine: WorkflowEngine | undefined;
  private readonly agentRunner: AgentRunner | undefined;
  private readonly aiMemoryRepository: AIMemoryRepository | undefined;
  private readonly aiPersonaRepository: AIPersonaRepository | undefined;
  private readonly aiQuotaTracker: AIQuotaTracker | undefined;
  private readonly aiMediaQuotaTracker: AIQuotaTracker | undefined;
  private readonly aiMultiQuotaTracker: AIQuotaTracker | undefined;
  private readonly aiMultimodalService: AIMultimodalService | undefined;
  private readonly progressionRepository: ProgressionRepository | undefined;
  private readonly inventoryRepository: InventoryRepository | undefined;
  private readonly achievementRepository: AchievementRepository | undefined;
  private readonly rpgRepository: RpgRepository | undefined;
  private readonly progressionService: ProgressionService | undefined;
  private readonly automationEngine: AutomationEngine | undefined;
  private readonly sttConfig: { apiKey: string; baseUrl: string } | undefined;
  private readonly interactiveMessagesEnabled: boolean;
  private readonly statusMonitor: StatusMonitorService | undefined;
  private readonly autoTypingIndicator: boolean;
  private readonly databaseHealth: DatabaseHealthChecker | undefined;
  private readonly aiRouter: AIRouter | undefined;
  private readonly aiMaxHistoryMessages: number | undefined;
  private readonly errorNotifier: ErrorNotifier | undefined;
  private readonly requestRestart: ((replyChatId: string) => Promise<void>) | undefined;
  private readonly logger: CommandLogger;

  constructor(options: MessageHandlerOptions) {
    this.prefix = options.prefix;
    this.botName = options.botName;
    this.startedAt = options.startedAt;
    this.allowSelfMessages = options.allowSelfMessages;
    this.dedupCache = new BoundedCache<string, true>(options.dedupCacheSize);
    this.accessControl =
      options.allowedGroupIds !== undefined || options.allowedDmNumbers !== undefined
        ? new ChatAccessControl({
            ...(options.allowedGroupIds !== undefined
              ? { allowedGroupIds: options.allowedGroupIds }
              : {}),
            ...(options.allowedDmNumbers !== undefined
              ? { allowedDmNumbers: options.allowedDmNumbers }
              : {}),
          })
        : undefined;
    this.chatModeEnabled = options.chatModeEnabled ?? false;
    this.gateway = options.gateway;
    this.ownerAuth = options.ownerAuth;
    this.registry = options.registry;
    this.middlewares = options.middlewares ?? [];
    this.pluginController = options.pluginController;
    this.userRepository = options.userRepository;
    this.usageLogRepository = options.usageLogRepository;
    this.userPreferenceRepository = options.userPreferenceRepository;
    this.conversationRepository = options.conversationRepository;
    this.walletRepository = options.walletRepository;
    this.scheduledTaskRepository = options.scheduledTaskRepository;
    this.stickerPackRepository = options.stickerPackRepository;
    this.uptimeMonitorRepository = options.uptimeMonitorRepository;
    this.pollRepository = options.pollRepository;
    this.groupSettingsRepository = options.groupSettingsRepository;
    this.todoRepository = options.todoRepository;
    this.noteRepository = options.noteRepository;
    this.countdownRepository = options.countdownRepository;
    this.pomodoroRepository = options.pomodoroRepository;
    this.dailyBriefingRepository = options.dailyBriefingRepository;
    this.bookmarkRepository = options.bookmarkRepository;
    this.habitRepository = options.habitRepository;
    this.expenseRepository = options.expenseRepository;
    this.journalRepository = options.journalRepository;
    this.clipboardRepository = options.clipboardRepository;
    this.fileVaultRepository = options.fileVaultRepository;
    this.calendarEventRepository = options.calendarEventRepository;
    this.voiceNoteRepository = options.voiceNoteRepository;
    this.knowledgeBaseRepository = options.knowledgeBaseRepository;
    this.autoReplyRuleRepository = options.autoReplyRuleRepository;
    this.keywordTriggerRepository = options.keywordTriggerRepository;
    this.afkStatusRepository = options.afkStatusRepository;
    this.rssSubscriptionRepository = options.rssSubscriptionRepository;
    this.webChangeMonitorRepository = options.webChangeMonitorRepository;
    this.priceMonitorRepository = options.priceMonitorRepository;
    this.emailService = options.emailService;
    this.monitorFetchImpl = options.monitorFetchImpl;
    this.workflowRepository = options.workflowRepository;
    this.agentRunRepository = options.agentRunRepository;
    this.workflowEngine = options.workflowEngine;
    this.agentRunner = options.agentRunner;
    this.aiMemoryRepository = options.aiMemoryRepository;
    this.aiPersonaRepository = options.aiPersonaRepository;
    this.aiQuotaTracker = options.aiQuotaTracker;
    this.aiMediaQuotaTracker = options.aiMediaQuotaTracker;
    this.aiMultiQuotaTracker = options.aiMultiQuotaTracker;
    this.aiMultimodalService = options.aiMultimodalService;
    this.progressionRepository = options.progressionRepository;
    this.inventoryRepository = options.inventoryRepository;
    this.achievementRepository = options.achievementRepository;
    this.rpgRepository = options.rpgRepository;
    this.progressionService =
      options.progressionService ??
      (options.progressionRepository &&
      options.inventoryRepository &&
      options.achievementRepository &&
      options.rpgRepository
        ? new ProgressionService(
            options.progressionRepository,
            options.inventoryRepository,
            options.achievementRepository,
            options.rpgRepository,
            options.walletRepository,
          )
        : undefined);
    this.automationEngine = options.automationEngine;
    this.sttConfig = options.sttConfig;
    this.interactiveMessagesEnabled = options.interactiveMessagesEnabled ?? true;
    this.statusMonitor = options.statusMonitor;
    this.autoTypingIndicator = options.autoTypingIndicator ?? true;
    this.databaseHealth = options.databaseHealth;
    this.aiRouter = options.aiRouter;
    this.aiMaxHistoryMessages = options.aiMaxHistoryMessages;
    this.errorNotifier = options.errorNotifier;
    this.requestRestart = options.requestRestart;
    this.logger = options.logger;
  }

  async handle(message: NormalizedMessage): Promise<void> {
    if (!message.id || !message.chatId) {
      return;
    }

    if (!this.allowSelfMessages && message.isFromMe) {
      return;
    }

    if (this.dedupCache.has(message.id)) {
      this.logger.debug({ messageId: message.id }, 'Ignoring duplicate message');
      return;
    }
    this.dedupCache.set(message.id, true);

    // Access control allowlist applies to BOTH "!" commands and non-"!" chat mode.
    if (this.accessControl) {
      if (message.isGroup) {
        if (!this.accessControl.isGroupAllowed(message.chatId)) {
          const isOwner = this.ownerAuth.isOwner(message);
          const probe = parseCommand(message.text, this.prefix);
          if (isOwner && probe && (probe.name === 'groupid' || probe.name === 'gid')) {
            await this.safeReply(
              message,
              `ID grup ini: \`${message.chatId}\`\n\nTambahin ke \`ALLOWED_GROUP_IDS\` di \`.env\` kalau mau ngaktifin bot di sini.`,
            );
            return;
          }
          this.logger.debug({ chatId: message.chatId }, 'Ignoring message from non-allowlisted group');
          return;
        }
      } else {
        const isOwner = this.ownerAuth.isOwner(message);
        if (!this.accessControl.isDmChatAllowed(message, isOwner)) {
          this.logger.debug({ senderId: message.senderId }, 'Ignoring DM from non-allowlisted sender');
          return;
        }
      }
    }

    const parsed = parseCommand(message.text, this.prefix);
    if (parsed && (parsed.name === 'groupid' || parsed.name === 'gid')) {
      if (this.ownerAuth.isOwner(message) && message.isGroup) {
        await this.safeReply(message, `ID grup ini: \`${message.chatId}\``);
      }
      return;
    }
    if (!parsed) {
      if (this.automationEngine && !message.isFromMe) {
        await this.automationEngine.processNonCommand(message, async (aliasText) => {
          const aliasParsed = parseCommand(aliasText, this.prefix);
          if (aliasParsed) {
            await this.executeParsedCommand({ ...message, text: aliasText }, aliasParsed);
          }
        });
      }
      if (this.chatModeEnabled && !message.isFromMe) {
        await this.handleNaturalChat(message);
      }
      return;
    }

    await this.executeParsedCommand(message, parsed);
  }

  private async handleNaturalChat(message: NormalizedMessage): Promise<void> {
    const isOwner = this.ownerAuth.isOwner(message);

    if (message.isGroup) {
      const botStatus = this.gateway.getStatus?.() ?? null;
      if (!isBotTargetedInGroup(message, botStatus)) {
        return;
      }
    } else {
      const allowedDm = this.accessControl
        ? this.accessControl.isDmChatAllowed(message, isOwner)
        : isOwner;
      if (!allowedDm) {
        return;
      }
    }

    const userText = message.text.trim();
    if (!userText && !message.hasImage && !message.hasQuotedImage) {
      return;
    }

    const senderKey = message.senderId;
    if (this.inFlightChatUsers.has(senderKey)) {
      await this.safeReply(
        message,
        'Sabar bentar ya, pesan lu yang sebelumnya masih gua proses.',
      );
      return;
    }

    // Check if this sender has a pending ambiguous-hour reminder clarification in this chat
    const pendingKey = `${message.chatId}::${message.senderId}`;
    const pending = this.pendingReminders.get(pendingKey);
    if (pending) {
      if (Date.now() > pending.expiresAt) {
        this.pendingReminders.delete(pendingKey);
      } else {
        const dayPart = extractDayPartReply(userText);
        if (dayPart) {
          this.pendingReminders.delete(pendingKey);
          const resolvedCmdText = `${this.prefix}sremind ${pending.whenExpr} ${dayPart} ${pending.text}`;
          const resolvedParsed = parseCommand(resolvedCmdText, this.prefix);
          if (resolvedParsed) {
            await this.executeParsedCommand({ ...message, text: resolvedCmdText }, resolvedParsed);
            return;
          }
        }
      }
    }

    if (!this.aiRouter || !this.aiRouter.isEnabled()) {
      await this.safeReply(message, formatChatModeErrorReply(this.prefix, false));
      return;
    }

    if (this.aiQuotaTracker) {
      const quota = this.aiQuotaTracker.checkAndConsume(senderKey, isOwner);
      if (!quota.allowed) {
        await this.safeReply(message, formatChatModeErrorReply(this.prefix, true));
        return;
      }
    }

    this.inFlightChatUsers.add(senderKey);
    try {
      const enabledPluginNames = new Set(
        (this.pluginController?.listPlugins() ?? [])
          .filter((p) => p.state === 'enabled')
          .map((p) => p.name),
      );
      const featureCatalogPrompt = buildFeatureCatalogPrompt({
        allRegistered: this.registry.list(),
        enabledPluginNames,
        isOwner,
        prefix: this.prefix,
      });

      const intent = await classifyChatIntent({
        aiRouter: this.aiRouter,
        userText: userText || 'Buatin stiker dari gambar ini dong.',
        quotedText: message.quotedText ?? null,
        isGroup: message.isGroup,
        ...(message.hasImage !== undefined ? { hasImage: message.hasImage } : {}),
        ...(message.hasQuotedImage !== undefined ? { hasQuotedImage: message.hasQuotedImage } : {}),
        featureCatalogPrompt,
      });

      if (intent.intent === 'chat') {
        const replyText =
          intent.reply?.trim() || 'Oke, terus lu mau gua bantu apa nih?';
        await this.safeReply(message, replyText);
        return;
      }

      // For download intent, fall back to a supported link found in the user or replied message
      if (intent.intent === 'download' && !intent.url) {
        const combinedText = [userText, message.quotedText ?? ''].join(' ');
        intent.text = intent.text ? `${intent.text} ${combinedText}` : combinedText;
      }

      const mapped = buildSafeCommandFromIntent(intent, this.prefix, message.isGroup);
      if (!mapped) {
        await this.safeReply(message, 'Gua masih agak bingung, lu mau ngapain nih?');
        return;
      }
      if ('clarifyText' in mapped) {
        if (mapped.pendingReminder) {
          this.pendingReminders.set(pendingKey, {
            whenExpr: mapped.pendingReminder.whenExpr,
            text: mapped.pendingReminder.text,
            expiresAt: Date.now() + 5 * 60_000,
          });
        }
        await this.safeReply(message, mapped.clarifyText);
        return;
      }

      const subParsed = parseCommand(mapped.commandText, this.prefix);
      if (!subParsed) {
        await this.safeReply(message, 'Waduh, maksud lu belum bisa gua proses nih.');
        return;
      }

      // Double safety guard: NEVER allow AI chat mode to execute owner/admin commands.
      const resolved = this.registry.resolve(subParsed.name);
      if (
        !resolved ||
        resolved.handler.permission === 'owner' ||
        resolved.handler.ownerOnly === true
      ) {
        await this.safeReply(
          message,
          `Fitur itu nggak bisa gua jalanin lewat chat biasa. Pakai command \`${this.prefix}\` langsung aja ya.`,
        );
        return;
      }

      const capturedTexts: string[] = [];
      const capturingGateway = new Proxy(this.gateway, {
        get(target, prop, receiver) {
          if (prop === 'sendText') {
            return async (_targetChatId: string, text: string): Promise<string | null> => {
              capturedTexts.push(text);
              return 'chat-mode-captured';
            };
          }
          const value = Reflect.get(target, prop, receiver);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });

      await this.executeParsedCommand(
        { ...message, text: mapped.commandText },
        subParsed,
        capturingGateway,
      );

      if (capturedTexts.length > 0) {
        await this.safeReply(message, capturedTexts.join('\n\n').trim());
      }
    } catch (error) {
      this.logger.warn(
        { err: redactSecrets(String(error)), chatId: message.chatId, senderId: message.senderId },
        'Natural chat mode failed; "!" commands remain unaffected',
      );
      await this.safeReply(message, formatChatModeErrorReply(this.prefix, false));
    } finally {
      this.inFlightChatUsers.delete(senderKey);
    }
  }

  private async executeParsedCommand(
    message: NormalizedMessage,
    parsed: ParsedCommand,
    gatewayOverride?: MessagingGateway,
  ): Promise<void> {
    const activeGateway = gatewayOverride ?? this.gateway;
    const registered = this.registry.resolve(parsed.name);
    if (!registered) {
      return;
    }

    const isOwner = this.ownerAuth.isOwner(message);
    const userId = await this.safeUpsertUser(message, isOwner);

    const context: MiddlewareContext = {
      message,
      command: parsed,
      handler: registered.handler,
      ownerKey: registered.ownerKey,
      isOwner,
      userId,
      startedAt: this.startedAt,
      botName: this.botName,
      gateway: activeGateway,
      logger: this.logger,
      ...(this.pluginController ? { pluginController: this.pluginController } : {}),
      listCommands: () => this.registry.list(),
      ...(this.databaseHealth
        ? {
            getDatabaseStatus: () => this.databaseHealth!.ping(),
            databaseHealth: this.databaseHealth,
          }
        : {}),
      ...(this.aiRouter ? { aiRouter: this.aiRouter } : {}),
      ...(this.aiMaxHistoryMessages !== undefined
        ? { aiMaxHistoryMessages: this.aiMaxHistoryMessages }
        : {}),
      ...(this.userPreferenceRepository
        ? { userPreferenceRepository: this.userPreferenceRepository }
        : {}),
      ...(this.conversationRepository
        ? { conversationRepository: this.conversationRepository }
        : {}),
      ...(this.usageLogRepository ? { usageLogRepository: this.usageLogRepository } : {}),
      ...(this.userRepository ? { userRepository: this.userRepository } : {}),
      ...(this.walletRepository ? { walletRepository: this.walletRepository } : {}),
      ...(this.scheduledTaskRepository
        ? { scheduledTaskRepository: this.scheduledTaskRepository }
        : {}),
      ...(this.stickerPackRepository
        ? { stickerPackRepository: this.stickerPackRepository }
        : {}),
      ...(this.uptimeMonitorRepository
        ? { uptimeMonitorRepository: this.uptimeMonitorRepository }
        : {}),
      ...(this.pollRepository ? { pollRepository: this.pollRepository } : {}),
      ...(this.groupSettingsRepository
        ? { groupSettingsRepository: this.groupSettingsRepository }
        : {}),
      ...(this.todoRepository ? { todoRepository: this.todoRepository } : {}),
      ...(this.noteRepository ? { noteRepository: this.noteRepository } : {}),
      ...(this.countdownRepository ? { countdownRepository: this.countdownRepository } : {}),
      ...(this.pomodoroRepository ? { pomodoroRepository: this.pomodoroRepository } : {}),
      ...(this.dailyBriefingRepository
        ? { dailyBriefingRepository: this.dailyBriefingRepository }
        : {}),
      ...(this.bookmarkRepository ? { bookmarkRepository: this.bookmarkRepository } : {}),
      ...(this.habitRepository ? { habitRepository: this.habitRepository } : {}),
      ...(this.expenseRepository ? { expenseRepository: this.expenseRepository } : {}),
      ...(this.journalRepository ? { journalRepository: this.journalRepository } : {}),
      ...(this.clipboardRepository ? { clipboardRepository: this.clipboardRepository } : {}),
      ...(this.fileVaultRepository ? { fileVaultRepository: this.fileVaultRepository } : {}),
      ...(this.calendarEventRepository
        ? { calendarEventRepository: this.calendarEventRepository }
        : {}),
      ...(this.voiceNoteRepository ? { voiceNoteRepository: this.voiceNoteRepository } : {}),
      ...(this.knowledgeBaseRepository
        ? { knowledgeBaseRepository: this.knowledgeBaseRepository }
        : {}),
      ...(this.autoReplyRuleRepository
        ? { autoReplyRuleRepository: this.autoReplyRuleRepository }
        : {}),
      ...(this.keywordTriggerRepository
        ? { keywordTriggerRepository: this.keywordTriggerRepository }
        : {}),
      ...(this.afkStatusRepository
        ? { afkStatusRepository: this.afkStatusRepository }
        : {}),
      ...(this.rssSubscriptionRepository
        ? { rssSubscriptionRepository: this.rssSubscriptionRepository }
        : {}),
      ...(this.webChangeMonitorRepository
        ? { webChangeMonitorRepository: this.webChangeMonitorRepository }
        : {}),
      ...(this.priceMonitorRepository
        ? { priceMonitorRepository: this.priceMonitorRepository }
        : {}),
      ...(this.emailService ? { emailService: this.emailService } : {}),
      ...(this.monitorFetchImpl ? { monitorFetchImpl: this.monitorFetchImpl } : {}),
      ...(this.workflowRepository ? { workflowRepository: this.workflowRepository } : {}),
      ...(this.agentRunRepository ? { agentRunRepository: this.agentRunRepository } : {}),
      ...(this.workflowEngine ? { workflowEngine: this.workflowEngine } : {}),
      ...(this.agentRunner ? { agentRunner: this.agentRunner } : {}),
      ...(this.aiMemoryRepository ? { aiMemoryRepository: this.aiMemoryRepository } : {}),
      ...(this.aiPersonaRepository ? { aiPersonaRepository: this.aiPersonaRepository } : {}),
      ...(this.aiQuotaTracker ? { aiQuotaTracker: this.aiQuotaTracker } : {}),
      ...(this.aiMediaQuotaTracker ? { aiMediaQuotaTracker: this.aiMediaQuotaTracker } : {}),
      ...(this.aiMultiQuotaTracker ? { aiMultiQuotaTracker: this.aiMultiQuotaTracker } : {}),
      ...(this.aiMultimodalService ? { aiMultimodalService: this.aiMultimodalService } : {}),
      ...(this.progressionRepository ? { progressionRepository: this.progressionRepository } : {}),
      ...(this.inventoryRepository ? { inventoryRepository: this.inventoryRepository } : {}),
      ...(this.achievementRepository ? { achievementRepository: this.achievementRepository } : {}),
      ...(this.rpgRepository ? { rpgRepository: this.rpgRepository } : {}),
      ...(this.progressionService ? { progressionService: this.progressionService } : {}),
      executeWorkflowCommand: async (commandText: string, chatId: string): Promise<string> => {
        const subParsed = parseCommand(commandText, this.prefix);
        if (!subParsed) return '';
        const captured: string[] = [];
        const capturingGateway: MessagingGateway = {
          ...this.gateway,
          sendText: async (_targetChatId: string, text: string) => {
            captured.push(text);
            return 'wf-captured';
          },
        };
        const subRegistered = this.registry.resolve(subParsed.name);
        if (!subRegistered) return `Command ${commandText} not found.`;
        const subCtx: MiddlewareContext = {
          message: { ...message, chatId, text: commandText },
          command: subParsed,
          handler: subRegistered.handler,
          ownerKey: subRegistered.ownerKey,
          isOwner,
          userId,
          startedAt: this.startedAt,
          botName: this.botName,
          gateway: capturingGateway,
          logger: this.logger,
          listCommands: () => this.registry.list(),
          ...(this.aiRouter ? { aiRouter: this.aiRouter } : {}),
          ...(this.todoRepository ? { todoRepository: this.todoRepository } : {}),
          ...(this.noteRepository ? { noteRepository: this.noteRepository } : {}),
          ...(this.knowledgeBaseRepository
            ? { knowledgeBaseRepository: this.knowledgeBaseRepository }
            : {}),
          reply: async (text: string) => {
            captured.push(text);
          },
        };
        await runMiddlewarePipeline(this.middlewares, subCtx, async () => {
          await subRegistered.handler.execute(subCtx);
        });
        return captured.join('\n');
      },
      ...(this.sttConfig ? { sttConfig: this.sttConfig } : {}),
      interactiveMessagesEnabled: this.interactiveMessagesEnabled,
      ...(this.statusMonitor ? { statusMonitor: this.statusMonitor } : {}),
      ...(this.requestRestart ? { requestRestart: this.requestRestart } : {}),
      react: async (emoji: string) => {
        if (!this.gateway.sendReaction) return;
        const targetKey = message.messageKey ?? {
          remoteJid: message.chatId,
          id: message.id,
          fromMe: message.isFromMe,
          ...(message.isGroup ? { participant: message.senderId } : {}),
        };
        try {
          await this.gateway.sendReaction(message.chatId, targetKey, emoji);
        } catch (err) {
          this.logger.debug({ err, chatId: message.chatId, messageId: message.id }, 'Best-effort react failed');
        }
      },
      sendPresence: async (state: PresenceState) => {
        try {
          if (this.gateway.sendPresence) {
            await this.gateway.sendPresence(message.chatId, state);
          } else if (this.gateway.sendTyping && (state === 'composing' || state === 'paused')) {
            await this.gateway.sendTyping(message.chatId, state === 'composing');
          }
        } catch (err) {
          this.logger.debug({ err, chatId: message.chatId, state }, 'Best-effort sendPresence failed');
        }
      },
      reply: async (text: string) => {
        await activeGateway.sendText(message.chatId, text, message.id);
      },
    };

    const startedAt = Date.now();
    let success = true;
    let errorMessage: string | null = null;

    const isSlowCommand = Boolean(
      registered.handler.slow ||
        ['downloader', 'media', 'heavy-media'].includes(registered.ownerKey) ||
        ['research', 'search', 'news', 'scanurl'].includes(registered.handler.name),
    );
    const sendTypingSafe = async (state: 'composing' | 'paused'): Promise<void> => {
      try {
        if (this.gateway.sendPresence) {
          await this.gateway.sendPresence(message.chatId, state);
        } else if (this.gateway.sendTyping) {
          await this.gateway.sendTyping(message.chatId, state === 'composing');
        }
      } catch {
        // Best-effort presence update must never break command execution
      }
    };

    let typingTimer: NodeJS.Timeout | null = null;
    if (this.autoTypingIndicator && isSlowCommand) {
      void sendTypingSafe('composing');
      typingTimer = setInterval(() => {
        void sendTypingSafe('composing');
      }, 9000);
      typingTimer.unref?.();
    }

    try {
      await runMiddlewarePipeline(this.middlewares, context, async () => {
        await registered.handler.execute(context);
      });
    } catch (error) {
      success = false;
      errorMessage = error instanceof Error ? error.message : String(error);
      this.logger.error(
        {
          err: error,
          command: registered.handler.name,
          ownerKey: registered.ownerKey,
          chatId: message.chatId,
          messageId: message.id,
        },
        'Command execution failed',
      );
      void this.errorNotifier?.notify(`command:${registered.handler.name}`, error);
      await this.safeReply(message, 'An unexpected error occurred while executing that command.');
    } finally {
      if (typingTimer !== null) {
        clearInterval(typingTimer);
        void sendTypingSafe('paused');
      }
      await this.safeRecordUsage({
        userId,
        commandName: registered.handler.name,
        pluginName: registered.ownerKey,
        chatId: message.chatId,
        isGroup: message.isGroup,
        success,
        durationMs: Math.max(0, Date.now() - startedAt),
        errorMessage,
      });
      if (success && userId && this.progressionService) {
        await this.progressionService.awardPassiveCommandXp(userId).catch((err) => {
          this.logger.debug({ err, userId }, 'Passive XP award failed (non-fatal)');
        });
      }
    }
  }

  private async safeUpsertUser(message: NormalizedMessage, isOwner: boolean): Promise<string | null> {
    if (!this.userRepository) {
      return null;
    }
    try {
      const user = await this.userRepository.upsertMinimalUser({
        phoneNumber: message.senderPhoneNumber,
        lid: message.senderLid,
        displayName: message.senderName,
        role: isOwner ? 'owner' : 'user',
      });
      return user?.id ?? null;
    } catch (error) {
      this.logger.warn(
        { err: error, senderId: message.senderId },
        'Failed to upsert minimal user profile; continuing without DB user id',
      );
      return null;
    }
  }

  private async safeRecordUsage(input: {
    userId: string | null;
    commandName: string;
    pluginName: string;
    chatId: string;
    isGroup: boolean;
    success: boolean;
    durationMs: number;
    errorMessage: string | null;
  }): Promise<void> {
    if (!this.usageLogRepository) {
      return;
    }
    try {
      await this.usageLogRepository.recordCommandUsage(input);
    } catch (error) {
      this.logger.warn(
        { err: error, commandName: input.commandName },
        'Failed to record command usage log',
      );
    }
  }

  private async safeReply(message: NormalizedMessage, text: string): Promise<void> {
    try {
      await this.gateway.sendText(message.chatId, text, message.id);
    } catch (error) {
      this.logger.error(
        {
          err: error,
          chatId: message.chatId,
          messageId: message.id,
        },
        'Failed to send error reply',
      );
    }
  }
}
