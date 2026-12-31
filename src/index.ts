import { readFile, unlink } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAIRouterFromEnv } from './adapters/ai/ai-router.js';
import { SupabaseClientWrapper } from './adapters/supabase/client.js';
import { createSupabaseRepositories } from './adapters/supabase/repositories.js';
import { BaileysGateway } from './adapters/whatsapp/baileys-gateway.js';
import { pingCommand } from './commands/ping.js';
import { statusCommand } from './commands/status.js';
import { loadEnvConfig } from './config/env.js';
import { AgentRunner } from './core/agent-runner.js';
import { AIMultimodalService } from './core/ai-multimodal.js';
import { AIQuotaTracker } from './core/ai-session.js';
import { AutomationEngine } from './core/automation-engine.js';
import { AutomationScheduler } from './core/automation-scheduler.js';
import { CommandRegistry } from './core/command-registry.js';
import { EmailService } from './core/email-client.js';
import { ErrorNotifier } from './core/error-notifier.js';
import { WorkflowEngine } from './core/workflow-engine.js';
import { GroupEventHandler } from './core/group-events.js';
import { createInMemoryRepositories } from './core/memory-repositories.js';
import { MessageHandler } from './core/message-handler.js';
import { OwnerAuthService } from './core/owner-auth.js';
import { PluginManager } from './core/plugin-manager.js';
import { ProductivityScheduler } from './core/productivity-scheduler.js';
import { ReminderScheduler } from './core/scheduler.js';
import { StatusMonitorService } from './core/status-monitor.js';
import { UptimeScheduler } from './core/uptime-scheduler.js';
import {
  createCooldownMiddleware,
  loggingMiddleware,
  permissionMiddleware,
} from './middleware/builtin.js';
import { acquireInstanceLock, type InstanceLockHandle } from './utils/instance-lock.js';
import { globalLogBuffer } from './utils/log-buffer.js';
import { createLogger } from './utils/logger.js';
import { startEventLoopMonitor } from './utils/runtime-metrics.js';

const RESTART_MARKER_PATH = resolve('.nova-restart.json');

async function main(): Promise<void> {
  const env = loadEnvConfig();
  const instanceLock: InstanceLockHandle = acquireInstanceLock(env.INSTANCE_LOCK_FILE);
  globalLogBuffer.configure(env.LOG_BUFFER_SIZE);
  startEventLoopMonitor();
  const logger = createLogger(env.LOG_LEVEL, env.NODE_ENV !== 'production');
  const startedAt = new Date();

  const ownerAuth = new OwnerAuthService({
    ownerNumbers: env.OWNER_NUMBERS,
    ownerLids: env.OWNER_LIDS,
  });

  if (!ownerAuth.hasConfiguredOwners()) {
    logger.warn(
      'OWNER_NUMBERS and OWNER_LIDS are both empty. Owner authentication is fail-closed; nobody can run owner-only commands.',
    );
  }

  let repositories = createInMemoryRepositories();
  if (env.SUPABASE_ENABLED) {
    const supabaseClient = new SupabaseClientWrapper({
      url: env.SUPABASE_URL,
      secretKey: env.SUPABASE_SECRET_KEY,
      logger,
    });
    const dbState = await supabaseClient.ping();
    logger.info({ supabase: dbState }, 'Supabase client initialized');
    repositories = createSupabaseRepositories(supabaseClient, logger);
  } else {
    logger.info('Supabase is disabled (SUPABASE_ENABLED=false); using in-memory repositories');
  }

  const registry = new CommandRegistry();
  registry.register(pingCommand, 'core');
  registry.register(statusCommand, 'core');

  const pluginManager = new PluginManager({
    registry,
    logger: logger.child({ module: 'plugin-manager' }),
    stateRepository: repositories.plugins,
  });

  const currentDir = dirname(fileURLToPath(import.meta.url));
  const pluginsDir = join(currentDir, 'plugins');
  await pluginManager.loadFromDirectory(pluginsDir);
  await pluginManager.initializeAll();

  const aiRouter = createAIRouterFromEnv(env, logger);
  logger.info(
    {
      aiEnabled: aiRouter.isEnabled(),
      providers: aiRouter.listConfiguredProviders(),
    },
    'AI router initialized',
  );

  const statusMonitor = new StatusMonitorService({
    enabled: env.STATUS_MONITOR_ENABLED,
    autoRead: env.STATUS_AUTO_READ,
    bufferSize: env.STATUS_BUFFER_SIZE,
  });

  const gateway = new BaileysGateway({
    botName: env.BOT_NAME,
    authDbPath: env.WA_AUTH_DB_PATH,
    allowSelfMessages: env.ALLOW_SELF_MESSAGES,
    reconnectBaseDelayMs: env.RECONNECT_BASE_DELAY_MS,
    reconnectMaxDelayMs: env.RECONNECT_MAX_DELAY_MS,
    sentMessageCacheSize: env.SENT_MESSAGE_CACHE_SIZE,
    retryMessageCacheSize: env.RETRY_MESSAGE_CACHE_SIZE,
    markOnlineOnConnect: env.MARK_ONLINE_ON_CONNECT,
    interactiveMessagesEnabled: env.INTERACTIVE_MESSAGES_ENABLED,
    groupMetadataCacheTtlMs: env.GROUP_METADATA_CACHE_TTL_MS,
    commandPrefix: env.COMMAND_PREFIX,
    statusMonitor,
    pollRepository: repositories.polls,
    logger,
  });

  const errorNotifier = new ErrorNotifier({
    gateway,
    logger: logger.child({ module: 'error-notifier' }),
    ownerNumbers: env.OWNER_NUMBERS,
    ownerLids: env.OWNER_LIDS,
    enabled: env.ERROR_ALERT_ENABLED,
    cooldownMs: env.ERROR_ALERT_COOLDOWN_MS,
    maxPerHour: env.ERROR_ALERT_MAX_PER_HOUR,
  });

  let shuttingDown = false;
  let scheduler: ReminderScheduler | null = null;
  let uptimeScheduler: UptimeScheduler | null = null;
  let productivityScheduler: ProductivityScheduler | null = null;
  let automationScheduler: AutomationScheduler | null = null;

  const shutdown = async (signal: string, exitCode = 0): Promise<void> => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    logger.info({ signal, exitCode }, 'Shutting down NOVA gracefully...');
    try {
      scheduler?.stop();
      uptimeScheduler?.stop();
      productivityScheduler?.stop();
      automationScheduler?.stop();
      await pluginManager.shutdownAll();
      await gateway.stop();
      instanceLock.release();
      process.exit(exitCode);
    } catch (error) {
      logger.error({ err: error }, 'Error during graceful shutdown');
      instanceLock.release();
      process.exit(1);
    }
  };

  const automationEngine = new AutomationEngine({
    autoReplyRules: repositories.autoReplyRules,
    keywordTriggers: repositories.keywordTriggers,
    gateway,
    logger: logger.child({ module: 'automation-engine' }),
    commandPrefix: env.COMMAND_PREFIX,
  });

  const workflowEngine = new WorkflowEngine({
    workflows: repositories.workflows,
    gateway,
    logger: logger.child({ module: 'workflow-engine' }),
    todos: repositories.todos,
    ...(aiRouter ? { aiRouter } : {}),
    ownerNumbers: env.OWNER_NUMBERS,
    ownerLids: env.OWNER_LIDS,
    commandPrefix: env.COMMAND_PREFIX,
  });

  const agentRunner = aiRouter
    ? new AgentRunner({
        aiRouter,
        agentRuns: repositories.agentRuns,
        todos: repositories.todos,
        notes: repositories.notes,
        knowledgeBase: repositories.knowledgeBase,
        uptimeMonitors: repositories.uptimeMonitors,
      })
    : undefined;

  const aiQuotaTracker = new AIQuotaTracker(env.AI_USER_HOURLY_LIMIT);
  const aiMediaQuotaTracker = new AIQuotaTracker(env.AI_MEDIA_HOURLY_LIMIT);
  const aiMultiQuotaTracker = new AIQuotaTracker(env.AI_MULTI_HOURLY_LIMIT);
  const openRouterHeaders: Record<string, string> = {};
  if (env.OPENROUTER_SITE_URL) openRouterHeaders['HTTP-Referer'] = env.OPENROUTER_SITE_URL;
  if (env.OPENROUTER_APP_NAME) openRouterHeaders['X-OpenRouter-Title'] = env.OPENROUTER_APP_NAME;

  const sttApiKey = env.AI_STT_API_KEY || env.GROQ_API_KEY;
  const sttBaseUrl = env.AI_STT_BASE_URL || env.GROQ_BASE_URL;
  const cloudflareAiBaseUrl = env.CLOUDFLARE_ACCOUNT_ID
    ? `https://api.cloudflare.com/client/v4/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/ai/v1`
    : '';

  const aiMultimodalService = new AIMultimodalService(
    {
      geminiApiKey: env.GEMINI_API_KEY,
      geminiBaseUrl: env.GEMINI_BASE_URL,
      geminiDefaultModel: env.GEMINI_DEFAULT_MODEL,
      geminiVisionModel: env.GEMINI_VISION_MODEL,
      visionModel: env.AI_VISION_MODEL,
      visionProviders: env.AI_VISION_PROVIDERS,
      allowPaidMultimodal: env.AI_ALLOW_PAID_MULTIMODAL,
      ...(env.OPENROUTER_API_KEY
        ? {
            openrouter: {
              apiKey: env.OPENROUTER_API_KEY,
              baseUrl: env.OPENROUTER_BASE_URL,
              ...(env.OPENROUTER_VISION_MODEL ? { visionModel: env.OPENROUTER_VISION_MODEL } : {}),
              ...(env.OPENROUTER_PDF_MODEL ? { pdfModel: env.OPENROUTER_PDF_MODEL } : {}),
              extraHeaders: openRouterHeaders,
            },
          }
        : {}),
      ...(env.NVIDIA_API_KEY
        ? {
            nvidia: {
              apiKey: env.NVIDIA_API_KEY,
              baseUrl: env.NVIDIA_BASE_URL,
              ...(env.NVIDIA_VISION_MODEL ? { visionModel: env.NVIDIA_VISION_MODEL } : {}),
            },
          }
        : {}),
      ...(env.DASHSCOPE_API_KEY
        ? {
            dashscope: {
              apiKey: env.DASHSCOPE_API_KEY,
              baseUrl: env.DASHSCOPE_BASE_URL,
              ...(env.DASHSCOPE_VISION_MODEL ? { visionModel: env.DASHSCOPE_VISION_MODEL } : {}),
            },
          }
        : {}),
      ...(env.CLOUDFLARE_API_TOKEN && cloudflareAiBaseUrl
        ? {
            cloudflare: {
              apiKey: env.CLOUDFLARE_API_TOKEN,
              baseUrl: cloudflareAiBaseUrl,
              ...(env.CLOUDFLARE_VISION_MODEL ? { visionModel: env.CLOUDFLARE_VISION_MODEL } : {}),
            },
          }
        : {}),
      ...(env.GROQ_API_KEY && env.GROQ_VISION_MODEL
        ? {
            groq: {
              apiKey: env.GROQ_API_KEY,
              baseUrl: env.GROQ_BASE_URL,
              visionModel: env.GROQ_VISION_MODEL,
            },
          }
        : {}),
      ...(env.VERCEL_AI_GATEWAY_API_KEY && env.VERCEL_VISION_MODEL
        ? {
            vercel: {
              apiKey: env.VERCEL_AI_GATEWAY_API_KEY,
              baseUrl: env.VERCEL_AI_GATEWAY_BASE_URL,
              visionModel: env.VERCEL_VISION_MODEL,
            },
          }
        : {}),
      ...(sttApiKey ? { stt: { apiKey: sttApiKey, baseUrl: sttBaseUrl, model: env.AI_STT_MODEL } } : {}),
      ...(env.AI_TTS_API_KEY
        ? {
            tts: {
              apiKey: env.AI_TTS_API_KEY,
              baseUrl: env.AI_TTS_BASE_URL,
              model: env.AI_TTS_MODEL,
              voice: env.AI_TTS_VOICE,
            },
          }
        : {}),
      imageGen: {
        enabled: env.AI_IMAGE_ENABLED,
        apiKey: env.AI_IMAGE_API_KEY,
        baseUrl: env.AI_IMAGE_BASE_URL,
        model: env.AI_IMAGE_MODEL,
      },
    },
    { logger: logger.child({ module: 'ai-multimodal' }) },
  );

  const emailService = new EmailService({
    enabled: env.EMAIL_ENABLED,
    imapHost: env.EMAIL_IMAP_HOST,
    imapPort: env.EMAIL_IMAP_PORT,
    imapUser: env.EMAIL_IMAP_USER,
    imapPass: env.EMAIL_IMAP_PASS,
    smtpHost: env.EMAIL_SMTP_HOST,
    smtpPort: env.EMAIL_SMTP_PORT,
    smtpUser: env.EMAIL_SMTP_USER,
    smtpPass: env.EMAIL_SMTP_PASS,
    from: env.EMAIL_FROM,
    resendApiKey: env.RESEND_API_KEY,
  });

  const messageHandler = new MessageHandler({
    prefix: env.COMMAND_PREFIX,
    botName: env.BOT_NAME,
    startedAt,
    allowSelfMessages: env.ALLOW_SELF_MESSAGES,
    dedupCacheSize: env.MESSAGE_DEDUP_CACHE_SIZE,
    allowedGroupIds: env.ALLOWED_GROUP_IDS,
    allowedDmNumbers: env.ALLOWED_DM_NUMBERS,
    chatModeEnabled: env.CHAT_MODE_ENABLED,
    gateway,
    ownerAuth,
    registry,
    middlewares: [
      loggingMiddleware,
      createCooldownMiddleware({ defaultCooldownMs: 1500 }),
      permissionMiddleware,
    ],
    pluginController: pluginManager,
    userRepository: repositories.users,
    usageLogRepository: repositories.usageLogs,
    userPreferenceRepository: repositories.userPreferences,
    conversationRepository: repositories.conversations,
    walletRepository: repositories.wallets,
    scheduledTaskRepository: repositories.scheduledTasks,
    stickerPackRepository: repositories.stickerPacks,
    uptimeMonitorRepository: repositories.uptimeMonitors,
    pollRepository: repositories.polls,
    groupSettingsRepository: repositories.groupSettings,
    todoRepository: repositories.todos,
    noteRepository: repositories.notes,
    countdownRepository: repositories.countdowns,
    pomodoroRepository: repositories.pomodoros,
    dailyBriefingRepository: repositories.dailyBriefings,
    bookmarkRepository: repositories.bookmarks,
    habitRepository: repositories.habits,
    expenseRepository: repositories.expenses,
    journalRepository: repositories.journals,
    clipboardRepository: repositories.clipboards,
    fileVaultRepository: repositories.fileVault,
    calendarEventRepository: repositories.calendarEvents,
    voiceNoteRepository: repositories.voiceNotes,
    knowledgeBaseRepository: repositories.knowledgeBase,
    autoReplyRuleRepository: repositories.autoReplyRules,
    keywordTriggerRepository: repositories.keywordTriggers,
    afkStatusRepository: repositories.afkStatus,
    rssSubscriptionRepository: repositories.rssSubscriptions,
    webChangeMonitorRepository: repositories.webChangeMonitors,
    priceMonitorRepository: repositories.priceMonitors,
    emailService,
    workflowRepository: repositories.workflows,
    agentRunRepository: repositories.agentRuns,
    workflowEngine,
    ...(agentRunner ? { agentRunner } : {}),
    aiMemoryRepository: repositories.aiMemories,
    aiPersonaRepository: repositories.aiPersonas,
    aiQuotaTracker,
    aiMediaQuotaTracker,
    aiMultiQuotaTracker,
    aiMultimodalService,
    progressionRepository: repositories.progression,
    inventoryRepository: repositories.inventory,
    achievementRepository: repositories.achievements,
    rpgRepository: repositories.rpg,
    automationEngine,
    ...(env.GROQ_API_KEY
      ? { sttConfig: { apiKey: env.GROQ_API_KEY, baseUrl: env.GROQ_BASE_URL } }
      : {}),
    interactiveMessagesEnabled: env.INTERACTIVE_MESSAGES_ENABLED,
    statusMonitor,
    autoTypingIndicator: env.AUTO_TYPING_INDICATOR,
    databaseHealth: repositories.health,
    aiRouter,
    aiMaxHistoryMessages: env.AI_MAX_HISTORY_MESSAGES,
    errorNotifier,
    requestRestart: async (replyChatId: string) => {
      logger.info({ replyChatId }, 'Restart requested via WhatsApp command');
      await shutdown('restart_command', 0);
    },
    logger: logger.child({ module: 'message-handler' }),
  });

  gateway.onMessage((message) => messageHandler.handle(message));
  const groupEventHandler = new GroupEventHandler({
    gateway,
    groupSettingsRepository: repositories.groupSettings,
    allowedGroupIds: env.ALLOWED_GROUP_IDS,
    logger: logger.child({ module: 'group-events' }),
  });
  gateway.onGroupParticipantsUpdate((event) => groupEventHandler.handleParticipantsUpdate(event));
  gateway.onGroupUpdate((event) => groupEventHandler.handleGroupUpdate(event));
  gateway.onOpen(async () => {
    await errorNotifier.flushPending();
    try {
      const rawMarker = await readFile(RESTART_MARKER_PATH, 'utf8');
      await unlink(RESTART_MARKER_PATH).catch(() => {});
      const parsed = JSON.parse(rawMarker) as { chatId?: unknown };
      if (typeof parsed.chatId === 'string' && parsed.chatId.trim()) {
        await gateway.sendText(parsed.chatId, 'NOVA sudah kembali online (uptime 0s)');
      }
    } catch {
      // No restart marker present or unreadable; ignore cleanly
    }
  });

  scheduler = new ReminderScheduler({
    taskRepository: repositories.scheduledTasks,
    gateway,
    logger: logger.child({ module: 'reminder-scheduler' }),
    errorNotifier,
    staleTimeoutMs: env.TASK_STALE_TIMEOUT_MS,
  });

  uptimeScheduler = new UptimeScheduler({
    repository: repositories.uptimeMonitors,
    gateway,
    logger: logger.child({ module: 'uptime-scheduler' }),
    errorNotifier,
    pollIntervalMs: env.UPTIME_POLL_INTERVAL_MS,
    onMonitorDown: async (monitorId, summary) => {
      await workflowEngine.dispatchSmartEvent('uptime_down', monitorId, summary);
    },
  });

  productivityScheduler = new ProductivityScheduler({
    countdowns: repositories.countdowns,
    pomodoros: repositories.pomodoros,
    dailyBriefings: repositories.dailyBriefings,
    todos: repositories.todos,
    scheduledTasks: repositories.scheduledTasks,
    gateway,
    logger: logger.child({ module: 'productivity-scheduler' }),
    errorNotifier,
  });

  automationScheduler = new AutomationScheduler({
    rssSubscriptions: repositories.rssSubscriptions,
    webChangeMonitors: repositories.webChangeMonitors,
    priceMonitors: repositories.priceMonitors,
    gateway,
    logger: logger.child({ module: 'automation-scheduler' }),
    errorNotifier,
    onSmartEvent: async (eventType, filterKey, summary) => {
      await workflowEngine.dispatchSmartEvent(eventType, filterKey, summary);
    },
  });

  process.on('SIGINT', () => {
    void shutdown('SIGINT', 0);
  });
  process.on('SIGTERM', () => {
    void shutdown('SIGTERM', 0);
  });
  process.on('uncaughtException', (error) => {
    logger.error({ err: error }, 'Uncaught exception');
    void (async () => {
      await errorNotifier.notify('process:uncaughtException', error, 3000).catch(() => {});
      await shutdown('uncaughtException', 1);
    })();
  });
  process.on('unhandledRejection', (reason) => {
    logger.error({ err: reason }, 'Unhandled promise rejection');
    void (async () => {
      await errorNotifier.notify('process:unhandledRejection', reason, 3000).catch(() => {});
      await shutdown('unhandledRejection', 1);
    })();
  });

  logger.info({ botName: env.BOT_NAME, prefix: env.COMMAND_PREFIX }, 'Starting NOVA Phase 9B...');
  await gateway.start();
  scheduler.start();
  uptimeScheduler.start();
  productivityScheduler.start();
  automationScheduler.start();
}

void main().catch((error) => {
  console.error('Fatal startup error:', error);
  process.exit(1);
});
