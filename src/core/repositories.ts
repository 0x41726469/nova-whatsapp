import type { AIMessage } from './ai.js';
import type { DatabaseConnectionState } from './types.js';

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };
export type JsonObject = { [key: string]: JsonValue };

export interface BotUserRecord {
  id: string;
  phoneNumber: string | null;
  lid: string | null;
  displayName: string | null;
  role: 'owner' | 'user' | 'blocked';
  isActive: boolean;
  lastSeenAt: string | null;
}

export interface UpsertBotUserInput {
  phoneNumber: string | null;
  lid: string | null;
  displayName: string | null;
  role: 'owner' | 'user';
}

export interface ConfigRepository {
  get(key: string): Promise<JsonValue | null>;
  set(key: string, value: JsonValue, description?: string): Promise<void>;
}

export interface UserRepository {
  upsertMinimalUser(input: UpsertBotUserInput): Promise<BotUserRecord | null>;
  findByIdentity(phoneNumber: string | null, lid: string | null): Promise<BotUserRecord | null>;
}

export interface PersistedPluginState {
  name: string;
  version: string;
  description: string;
  enabled: boolean;
  isProtected: boolean;
  config: Record<string, unknown>;
}

export interface SyncPluginInput {
  name: string;
  version: string;
  description: string;
  defaultEnabled: boolean;
  isProtected: boolean;
  defaultConfig: Record<string, unknown>;
}

export interface PluginStateRepository {
  syncPluginMetadata(input: SyncPluginInput): Promise<PersistedPluginState>;
  setPluginEnabled(name: string, enabled: boolean): Promise<void>;
  getPluginConfig(name: string): Promise<Record<string, unknown> | null>;
  setPluginConfig(name: string, config: Record<string, unknown>): Promise<void>;
}

export interface UsageLogInput {
  userId: string | null;
  commandName: string;
  pluginName: string;
  chatId: string;
  isGroup: boolean;
  success: boolean;
  durationMs: number;
  errorMessage?: string | null;
  metadata?: Record<string, unknown>;
}

export interface UsageSummary {
  totalRequests: number;
  successCount: number;
  errorCount: number;
  totalTokens: number;
  topModels: Array<{ model: string; count: number }>;
  topCommands: Array<{ command: string; count: number }>;
}

export interface UsageLogRepository {
  recordCommandUsage(input: UsageLogInput): Promise<void>;
  getSummary(sinceIso: string): Promise<UsageSummary>;
}

export interface StickerPackPref {
  packName: string;
  author: string;
}

export interface StickerPackEntry {
  hash: string;
  isAnimated: boolean;
  addedAt: string;
}

export interface StickerPackRecord {
  id: string;
  userId: string;
  name: string;
  author: string;
  entries: StickerPackEntry[];
  updatedAt: string;
}

export interface StickerPackRepository {
  listPacks(userId: string): Promise<StickerPackRecord[]>;
  getPack(userId: string, name: string): Promise<StickerPackRecord | null>;
  addEntryToPack(input: {
    userId: string;
    name: string;
    author: string;
    entry: StickerPackEntry;
    maxEntries?: number;
  }): Promise<StickerPackRecord>;
  removePack(userId: string, name: string): Promise<boolean>;
}

export interface UserPreferenceRepository {
  getPreferredModel(userId: string): Promise<string | null>;
  setPreferredModel(userId: string, model: string | null): Promise<void>;
  getStickerPackPreference(userId: string): Promise<StickerPackPref | null>;
  setStickerPackPreference(userId: string, pref: StickerPackPref | null): Promise<void>;
  getSaveChatHistory(userId: string): Promise<boolean>;
  setSaveChatHistory(userId: string, enabled: boolean): Promise<void>;
  getActivePersonaKey?(userId: string): Promise<string | null>;
  setActivePersonaKey?(userId: string, personaKey: string | null): Promise<void>;
  getCustomSystemPrompt?(userId: string): Promise<string | null>;
  setCustomSystemPrompt?(userId: string, prompt: string | null): Promise<void>;
}

export interface ConversationRepository {
  getOrCreateConversation(input: {
    chatId: string;
    userId: string | null;
    isGroup: boolean;
  }): Promise<string>;
  getRecentMessages(conversationId: string, limit: number): Promise<AIMessage[]>;
  appendMessage(input: {
    conversationId: string;
    userId: string | null;
    role: 'user' | 'assistant' | 'system';
    content: string;
    waMessageId?: string | null;
    metadata?: Record<string, unknown>;
  }): Promise<void>;
  resetConversation(chatId: string, userId: string | null): Promise<void>;
  clearAllUserData(userId: string): Promise<number>;
}

export type TokenTxType = 'credit' | 'debit' | 'reward' | 'refund' | 'adjustment';

export interface WalletTransactionRecord {
  id: string;
  amount: number;
  balanceAfter: number;
  txType: TokenTxType;
  reason: string;
  createdAt: string;
}

export interface WalletDetails {
  walletId: string;
  userId: string;
  balance: number;
  lifetimeEarned: number;
  lifetimeSpent: number;
  lastDailyAt: string | null;
  recentTransactions: WalletTransactionRecord[];
}

export interface DailyClaimResult {
  claimed: boolean;
  balance: number;
  nextClaimAt: string;
  rewardAmount: number;
}

export interface TransferResult {
  fromBalance: number;
  toBalance: number;
}

export interface LeaderboardEntry {
  userId: string;
  displayName: string | null;
  phoneNumber: string | null;
  balance: number;
}

export interface WalletRepository {
  getWallet(userId: string, recentLimit?: number): Promise<WalletDetails>;
  claimDaily(userId: string, rewardAmount: number): Promise<DailyClaimResult>;
  transact(input: {
    userId: string;
    amount: number;
    txType: TokenTxType;
    reason: string;
    referenceId?: string;
    metadata?: Record<string, unknown>;
  }): Promise<{ balance: number; transactionId: string }>;
  transfer(input: {
    fromUserId: string;
    toUserId: string;
    amount: number;
    reason?: string;
  }): Promise<TransferResult>;
  getLeaderboard(limit?: number): Promise<LeaderboardEntry[]>;
}

export type ScheduledTaskStatus =
  | 'pending'
  | 'processing'
  | 'running'
  | 'sent'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface ScheduledTaskRecord {
  id: string;
  userId: string | null;
  chatId: string;
  taskType: string;
  payload: Record<string, unknown>;
  runAt: string;
  status: ScheduledTaskStatus;
  attempts: number;
  lastError: string | null;
  recurrenceRule?: string | null;
  isPaused?: boolean;
  lastRunAt?: string | null;
  createdAt: string;
  updatedAt?: string;
}

export interface ScheduledTaskRepository {
  createTask(input: {
    userId: string | null;
    chatId: string;
    taskType: string;
    payload: Record<string, unknown>;
    runAt: Date;
    recurrenceRule?: string | null;
  }): Promise<ScheduledTaskRecord>;
  countActiveByUser(userId: string): Promise<number>;
  listActiveByUser(userId: string): Promise<ScheduledTaskRecord[]>;
  listRecurringByUser(userId: string): Promise<ScheduledTaskRecord[]>;
  setRecurringPaused(taskIdOrPrefix: string, userId: string, isPaused: boolean): Promise<boolean>;
  rescheduleRecurringTask(taskId: string, nextRunAt: Date, lastRunAt: Date): Promise<void>;
  cancelByUser(taskIdOrPrefix: string, userId: string): Promise<boolean>;
  claimDueTasks(limit?: number): Promise<ScheduledTaskRecord[]>;
  markSent(taskId: string): Promise<void>;
  markFailed(taskId: string, errorMessage: string): Promise<void>;
  getStatusCounts(): Promise<Record<string, number>>;
  recoverStaleProcessingTasks(
    staleBeforeIso: string,
    maxAttempts?: number,
  ): Promise<{ recoveredPending: number; markedFailed: number }>;
}

export type UptimeMonitorStatus = 'unknown' | 'up' | 'down';

export interface UptimeMonitorRecord {
  id: string;
  userId: string;
  chatId: string;
  target: string;
  intervalMinutes: number;
  isActive: boolean;
  lastStatus: UptimeMonitorStatus;
  lastStatusCode: number | null;
  lastLatencyMs: number | null;
  avgLatencyMs: number | null;
  minLatencyMs: number | null;
  maxLatencyMs: number | null;
  totalChecks: number;
  totalUp: number;
  lastError: string | null;
  nextCheckAt: string;
  lastCheckedAt: string | null;
  createdAt: string;
}

export interface UptimeMonitorRepository {
  createMonitor(input: {
    userId: string;
    chatId: string;
    target: string;
    intervalMinutes: number;
  }): Promise<UptimeMonitorRecord>;
  countActiveByUser(userId: string): Promise<number>;
  listByUser(userId: string): Promise<UptimeMonitorRecord[]>;
  findByIdOrPrefix(idOrPrefix: string): Promise<UptimeMonitorRecord | null>;
  setActive(id: string, isActive: boolean): Promise<boolean>;
  remove(id: string): Promise<boolean>;
  claimDueMonitors(limit?: number): Promise<UptimeMonitorRecord[]>;
  recordCheckResult(
    id: string,
    result: {
      status: 'up' | 'down';
      statusCode: number | null;
      latencyMs: number | null;
      avgLatencyMs: number | null;
      minLatencyMs: number | null;
      maxLatencyMs: number | null;
      totalChecks: number;
      totalUp: number;
      lastError: string | null;
      checkedAt: Date;
    },
  ): Promise<void>;
  getSummaryCounts(): Promise<{ total: number; active: number; down: number }>;
}

export type PollVotesMap = Record<string, string[]>;

export interface PollRecord {
  id: string;
  shortId: string;
  chatId: string;
  messageId: string;
  creatorJid: string;
  question: string;
  options: string[];
  selectableCount: number;
  pollEncKeyB64: string | null;
  rawMessageJson: Record<string, unknown> | null;
  votesJson: PollVotesMap;
  isClosed: boolean;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreatePollInput {
  shortId: string;
  chatId: string;
  messageId: string;
  creatorJid: string;
  question: string;
  options: string[];
  selectableCount: number;
  pollEncKeyB64?: string | null;
  rawMessageJson?: Record<string, unknown> | null;
  createdBy?: string | null;
}

export interface PollRepository {
  createPoll(input: CreatePollInput): Promise<PollRecord>;
  findByShortId(shortId: string): Promise<PollRecord | null>;
  findByMessageId(messageId: string): Promise<PollRecord | null>;
  listByChat(chatId: string, limit?: number): Promise<PollRecord[]>;
  updateVotes(messageId: string, votes: PollVotesMap): Promise<void>;
  closePoll(shortId: string): Promise<boolean>;
}

export interface GroupSettingsRecord {
  chatId: string;
  welcomeEnabled: boolean;
  welcomeMessage: string | null;
  leaveEnabled: boolean;
  eventsEnabled: boolean;
  interactiveEnabled: boolean;
  updatedBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface UpdateGroupSettingsInput {
  welcomeEnabled?: boolean;
  welcomeMessage?: string | null;
  leaveEnabled?: boolean;
  eventsEnabled?: boolean;
  interactiveEnabled?: boolean;
  updatedBy?: string | null;
}

export interface GroupSettingsRepository {
  getByChatId(chatId: string): Promise<GroupSettingsRecord | null>;
  upsertSettings(chatId: string, input: UpdateGroupSettingsInput): Promise<GroupSettingsRecord>;
}

export type TodoPriority = 'low' | 'medium' | 'high';

export interface TodoRecord {
  id: string;
  shortId: string;
  userId: string;
  title: string;
  category: string;
  priority: TodoPriority;
  dueAt: string | null;
  isDone: boolean;
  doneAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TodoRepository {
  createTodo(input: {
    shortId: string;
    userId: string;
    title: string;
    category?: string;
    priority?: TodoPriority;
    dueAt?: Date | null;
  }): Promise<TodoRecord>;
  listByUser(
    userId: string,
    filter?: { status?: 'active' | 'done' | 'all'; category?: string },
  ): Promise<TodoRecord[]>;
  markDone(userId: string, shortId: string): Promise<TodoRecord | null>;
  updateTitle(userId: string, shortId: string, title: string): Promise<TodoRecord | null>;
  deleteByUser(userId: string, shortId: string): Promise<boolean>;
}

export interface NoteRecord {
  id: string;
  shortId: string;
  userId: string;
  title: string;
  content: string;
  tags: string[];
  isPinned: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface NoteRepository {
  createNote(input: {
    shortId: string;
    userId: string;
    title: string;
    content: string;
    tags?: string[];
  }): Promise<NoteRecord>;
  listByUser(userId: string, limit?: number): Promise<NoteRecord[]>;
  getByUser(userId: string, shortId: string): Promise<NoteRecord | null>;
  searchByUser(userId: string, query: string): Promise<NoteRecord[]>;
  togglePin(userId: string, shortId: string): Promise<NoteRecord | null>;
  deleteByUser(userId: string, shortId: string): Promise<boolean>;
}

export interface CountdownRecord {
  id: string;
  shortId: string;
  userId: string;
  chatId: string;
  title: string;
  targetAt: string;
  notifyOnReach: boolean;
  notifiedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CountdownRepository {
  createCountdown(input: {
    shortId: string;
    userId: string;
    chatId: string;
    title: string;
    targetAt: Date;
    notifyOnReach?: boolean;
  }): Promise<CountdownRecord>;
  listByUser(userId: string): Promise<CountdownRecord[]>;
  deleteByUser(userId: string, shortId: string): Promise<boolean>;
  listDueCountdowns(nowIso: string, limit?: number): Promise<CountdownRecord[]>;
  markNotified(id: string, notifiedAtIso: string): Promise<void>;
}

export type PomodoroPhase = 'work' | 'break' | 'completed' | 'cancelled';

export interface PomodoroSessionRecord {
  id: string;
  userId: string;
  chatId: string;
  label: string | null;
  phase: PomodoroPhase;
  workMinutes: number;
  breakMinutes: number;
  roundsTotal: number;
  roundsDone: number;
  phaseEndsAt: string;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface PomodoroRepository {
  getActiveByUser(userId: string): Promise<PomodoroSessionRecord | null>;
  startSession(input: {
    userId: string;
    chatId: string;
    label: string | null;
    workMinutes: number;
    breakMinutes: number;
    roundsTotal: number;
    phaseEndsAt: Date;
  }): Promise<PomodoroSessionRecord>;
  stopActiveByUser(userId: string): Promise<PomodoroSessionRecord | null>;
  listDueSessions(nowIso: string, limit?: number): Promise<PomodoroSessionRecord[]>;
  updateSessionState(
    id: string,
    update: {
      phase: PomodoroPhase;
      roundsDone: number;
      phaseEndsAt: Date;
      isActive: boolean;
    },
  ): Promise<void>;
}

export interface DailyBriefingRecord {
  userId: string;
  chatId: string;
  enabled: boolean;
  sendTimeWib: string;
  includeWeatherCity: string | null;
  lastSentDate: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DailyBriefingRepository {
  getByUser(userId: string): Promise<DailyBriefingRecord | null>;
  upsertSettings(
    userId: string,
    input: {
      chatId: string;
      enabled: boolean;
      sendTimeWib?: string;
      includeWeatherCity?: string | null;
    },
  ): Promise<DailyBriefingRecord>;
  listDueBriefings(currentTimeWib: string, todayDateWib: string): Promise<DailyBriefingRecord[]>;
  markSent(userId: string, dateWib: string): Promise<boolean>;
}

export interface BookmarkRecord {
  id: string;
  shortId: string;
  userId: string;
  title: string;
  url: string;
  tags: string[];
  createdAt: string;
  updatedAt: string;
}

export interface BookmarkRepository {
  createBookmark(input: {
    shortId: string;
    userId: string;
    title: string;
    url: string;
    tags?: string[];
  }): Promise<BookmarkRecord>;
  listByUser(userId: string, query?: string): Promise<BookmarkRecord[]>;
  deleteByUser(userId: string, shortId: string): Promise<boolean>;
}

export interface HabitRecord {
  id: string;
  shortId: string;
  userId: string;
  name: string;
  targetPerWeek: number;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface HabitLogRecord {
  id: string;
  habitId: string;
  userId: string;
  logDate: string; // YYYY-MM-DD WIB
  createdAt: string;
}

export interface HabitRepository {
  createHabit(input: {
    shortId: string;
    userId: string;
    name: string;
    targetPerWeek?: number;
  }): Promise<HabitRecord>;
  listByUser(userId: string): Promise<HabitRecord[]>;
  logDone(
    userId: string,
    shortId: string,
    logDate: string,
  ): Promise<{ habit: HabitRecord; alreadyLogged: boolean } | null>;
  undoLog(userId: string, shortId: string, logDate: string): Promise<boolean>;
  listLogsByUser(userId: string, sinceDate?: string): Promise<HabitLogRecord[]>;
  deleteByUser(userId: string, shortId: string): Promise<boolean>;
}

export type ExpenseTxType = 'expense' | 'income';

export interface ExpenseRecord {
  id: string;
  shortId: string;
  userId: string;
  type: ExpenseTxType;
  amountIdr: number;
  category: string;
  note: string | null;
  txDate: string; // YYYY-MM-DD WIB
  createdAt: string;
  updatedAt: string;
}

export interface BudgetRecord {
  id: string;
  userId: string;
  category: string; // '__total__' or category name
  monthlyLimitIdr: number;
  createdAt: string;
  updatedAt: string;
}

export interface ExpenseRepository {
  addTransaction(input: {
    shortId: string;
    userId: string;
    type: ExpenseTxType;
    amountIdr: number;
    category: string;
    note?: string | null;
    txDate: string;
  }): Promise<ExpenseRecord>;
  listByUser(
    userId: string,
    filter?: { monthWib?: string; txDate?: string },
  ): Promise<ExpenseRecord[]>;
  deleteByUser(userId: string, shortId: string): Promise<boolean>;
  setBudget(userId: string, category: string, monthlyLimitIdr: number): Promise<BudgetRecord>;
  listBudgets(userId: string): Promise<BudgetRecord[]>;
  deleteBudget(userId: string, category: string): Promise<boolean>;
}

export interface JournalRecord {
  id: string;
  shortId: string;
  userId: string;
  entryDate: string; // YYYY-MM-DD WIB
  mood: string | null;
  content: string;
  tags: string[];
  createdAt: string;
  updatedAt: string;
}

export interface JournalRepository {
  createEntry(input: {
    shortId: string;
    userId: string;
    entryDate: string;
    mood?: string | null;
    content: string;
    tags?: string[];
  }): Promise<JournalRecord>;
  listByUser(userId: string, monthWib?: string): Promise<JournalRecord[]>;
  getByUser(userId: string, shortId: string): Promise<JournalRecord | null>;
  searchByUser(userId: string, query: string): Promise<JournalRecord[]>;
  deleteByUser(userId: string, shortId: string): Promise<boolean>;
}

export interface ClipboardRecord {
  id: string;
  shortId: string;
  userId: string;
  label: string | null;
  content: string;
  isPinned: boolean;
  expiresAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ClipboardRepository {
  saveClip(input: {
    shortId: string;
    userId: string;
    label?: string | null;
    content: string;
  }): Promise<ClipboardRecord>;
  listByUser(userId: string): Promise<ClipboardRecord[]>;
  getByUser(userId: string, shortId: string): Promise<ClipboardRecord | null>;
  togglePin(userId: string, shortId: string): Promise<ClipboardRecord | null>;
  deleteByUser(userId: string, shortId: string): Promise<boolean>;
  clearByUser(userId: string): Promise<number>;
}

export interface UserFileRecord {
  id: string;
  shortId: string;
  userId: string;
  displayName: string;
  storageName: string;
  mimeType: string;
  sizeBytes: number;
  tag: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface FileVaultRepository {
  createFile(input: {
    shortId: string;
    userId: string;
    displayName: string;
    storageName: string;
    mimeType: string;
    sizeBytes: number;
    tag?: string | null;
  }): Promise<UserFileRecord>;
  listByUser(userId: string, tag?: string): Promise<UserFileRecord[]>;
  getByUser(userId: string, shortId: string): Promise<UserFileRecord | null>;
  deleteByUser(userId: string, shortId: string): Promise<UserFileRecord | null>;
  getQuotaSummary(userId: string): Promise<{ count: number; totalBytes: number }>;
}

export interface CalendarEventRecord {
  id: string;
  shortId: string;
  userId: string;
  uid: string;
  title: string;
  description: string | null;
  location: string | null;
  startAt: string;
  endAt: string | null;
  allDay: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CalendarEventRepository {
  upsertEvent(input: {
    shortId: string;
    userId: string;
    uid: string;
    title: string;
    description?: string | null;
    location?: string | null;
    startAt: Date;
    endAt?: Date | null;
    allDay?: boolean;
  }): Promise<{ event: CalendarEventRecord; created: boolean }>;
  listByUser(
    userId: string,
    range?: { fromIso?: string; toIso?: string },
  ): Promise<CalendarEventRecord[]>;
  deleteByUser(userId: string, shortId: string): Promise<boolean>;
}

export interface VoiceNoteRecord {
  id: string;
  shortId: string;
  userId: string;
  title: string | null;
  transcript: string | null;
  durationSec: number | null;
  storageName: string | null;
  mimeType: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface VoiceNoteRepository {
  createVoiceNote(input: {
    shortId: string;
    userId: string;
    title?: string | null;
    transcript?: string | null;
    durationSec?: number | null;
    storageName?: string | null;
    mimeType?: string | null;
  }): Promise<VoiceNoteRecord>;
  listByUser(userId: string): Promise<VoiceNoteRecord[]>;
  getByUser(userId: string, shortId: string): Promise<VoiceNoteRecord | null>;
  searchByUser(userId: string, query: string): Promise<VoiceNoteRecord[]>;
  deleteByUser(userId: string, shortId: string): Promise<VoiceNoteRecord | null>;
}

export interface KnowledgeBaseEntryRecord {
  id: string;
  shortId: string;
  userId: string;
  title: string;
  content: string;
  sourceUrl: string | null;
  tags: string[];
  createdAt: string;
  updatedAt: string;
}

export interface KnowledgeBaseRepository {
  createEntry(input: {
    shortId: string;
    userId: string;
    title: string;
    content: string;
    sourceUrl?: string | null;
    tags?: string[];
  }): Promise<KnowledgeBaseEntryRecord>;
  listByUser(userId: string): Promise<KnowledgeBaseEntryRecord[]>;
  getByUser(userId: string, shortId: string): Promise<KnowledgeBaseEntryRecord | null>;
  searchByUser(userId: string, query: string): Promise<KnowledgeBaseEntryRecord[]>;
  deleteByUser(userId: string, shortId: string): Promise<boolean>;
}

export type RuleMatchMode = 'always' | 'exact' | 'contains' | 'startswith' | 'word';
export type TriggerMatchMode = 'exact' | 'contains' | 'startswith' | 'word';
export type TriggerActionType = 'reply' | 'react' | 'alias';

export interface AutoReplyRuleRecord {
  id: string;
  shortId: string;
  scopeChatId: string;
  ownerUserId: string;
  name: string;
  matchMode: RuleMatchMode;
  triggerText: string | null;
  responseText: string;
  cooldownSec: number;
  activeHoursWib: string | null;
  isEnabled: boolean;
  lastTriggeredAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AutoReplyRuleRepository {
  createRule(input: {
    shortId: string;
    scopeChatId: string;
    ownerUserId: string;
    name: string;
    matchMode: RuleMatchMode;
    triggerText?: string | null;
    responseText: string;
    cooldownSec?: number;
    activeHoursWib?: string | null;
  }): Promise<AutoReplyRuleRecord>;
  listByScope(scopeChatId: string): Promise<AutoReplyRuleRecord[]>;
  listActiveForChat(chatId: string): Promise<AutoReplyRuleRecord[]>;
  setEnabled(scopeChatId: string, shortId: string, isEnabled: boolean): Promise<boolean>;
  deleteRule(scopeChatId: string, shortId: string): Promise<boolean>;
  touchTriggered(id: string, atIso: string): Promise<void>;
}

export interface KeywordTriggerRecord {
  id: string;
  shortId: string;
  chatId: string;
  createdBy: string;
  keyword: string;
  matchMode: TriggerMatchMode;
  actionType: TriggerActionType;
  actionValue: string;
  cooldownSec: number;
  isEnabled: boolean;
  triggerCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface KeywordTriggerRepository {
  createTrigger(input: {
    shortId: string;
    chatId: string;
    createdBy: string;
    keyword: string;
    matchMode: TriggerMatchMode;
    actionType: TriggerActionType;
    actionValue: string;
    cooldownSec?: number;
  }): Promise<KeywordTriggerRecord>;
  listByChat(chatId: string): Promise<KeywordTriggerRecord[]>;
  listActiveByChat(chatId: string): Promise<KeywordTriggerRecord[]>;
  setEnabled(chatId: string, shortId: string, isEnabled: boolean): Promise<boolean>;
  deleteTrigger(chatId: string, shortId: string): Promise<boolean>;
  incrementTriggerCount(id: string): Promise<void>;
}

export interface UserAfkRecord {
  userId: string;
  isAfk: boolean;
  reason: string | null;
  sinceAt: string | null;
}

export interface AfkStatusRepository {
  getByUser(userId: string): Promise<UserAfkRecord | null>;
  setAfk(userId: string, isAfk: boolean, reason?: string | null): Promise<UserAfkRecord>;
}

export interface RssSubscriptionRecord {
  id: string;
  shortId: string;
  userId: string;
  chatId: string;
  title: string;
  feedUrl: string;
  intervalMinutes: number;
  seenGuids: string[];
  failCount: number;
  lastError: string | null;
  lastCheckedAt: string | null;
  isEnabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface RssSubscriptionRepository {
  createSubscription(input: {
    shortId: string;
    userId: string;
    chatId: string;
    title: string;
    feedUrl: string;
    intervalMinutes: number;
    seenGuids?: string[];
  }): Promise<RssSubscriptionRecord>;
  listByUser(userId: string): Promise<RssSubscriptionRecord[]>;
  getByUser(userId: string, shortId: string): Promise<RssSubscriptionRecord | null>;
  listDue(nowIso: string, limit?: number): Promise<RssSubscriptionRecord[]>;
  setEnabled(userId: string, shortId: string, isEnabled: boolean): Promise<boolean>;
  deleteByUser(userId: string, shortId: string): Promise<boolean>;
  recordCheckSuccess(
    id: string,
    seenGuids: string[],
    checkedAtIso: string,
    title?: string,
  ): Promise<void>;
  recordCheckFailure(id: string, errorMsg: string, checkedAtIso: string): Promise<void>;
}

export interface WebChangeMonitorRecord {
  id: string;
  shortId: string;
  userId: string;
  chatId: string;
  label: string;
  url: string;
  intervalMinutes: number;
  lastHash: string | null;
  lastSnippet: string | null;
  failCount: number;
  lastError: string | null;
  lastCheckedAt: string | null;
  isEnabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface WebChangeMonitorRepository {
  createMonitor(input: {
    shortId: string;
    userId: string;
    chatId: string;
    label: string;
    url: string;
    intervalMinutes: number;
    lastHash: string | null;
    lastSnippet: string | null;
  }): Promise<WebChangeMonitorRecord>;
  listByUser(userId: string): Promise<WebChangeMonitorRecord[]>;
  getByUser(userId: string, shortId: string): Promise<WebChangeMonitorRecord | null>;
  listDue(nowIso: string, limit?: number): Promise<WebChangeMonitorRecord[]>;
  setEnabled(userId: string, shortId: string, isEnabled: boolean): Promise<boolean>;
  deleteByUser(userId: string, shortId: string): Promise<boolean>;
  recordCheckSuccess(
    id: string,
    lastHash: string,
    lastSnippet: string,
    checkedAtIso: string,
  ): Promise<void>;
  recordCheckFailure(id: string, errorMsg: string, checkedAtIso: string): Promise<void>;
}

export interface PriceMonitorRecord {
  id: string;
  shortId: string;
  userId: string;
  chatId: string;
  label: string;
  url: string;
  currency: string;
  targetPrice: number | null;
  lastPrice: number | null;
  intervalMinutes: number;
  failCount: number;
  lastError: string | null;
  lastCheckedAt: string | null;
  isEnabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface PriceMonitorRepository {
  createMonitor(input: {
    shortId: string;
    userId: string;
    chatId: string;
    label: string;
    url: string;
    currency: string;
    targetPrice: number | null;
    lastPrice: number | null;
    intervalMinutes: number;
  }): Promise<PriceMonitorRecord>;
  listByUser(userId: string): Promise<PriceMonitorRecord[]>;
  getByUser(userId: string, shortId: string): Promise<PriceMonitorRecord | null>;
  listDue(nowIso: string, limit?: number): Promise<PriceMonitorRecord[]>;
  setEnabled(userId: string, shortId: string, isEnabled: boolean): Promise<boolean>;
  deleteByUser(userId: string, shortId: string): Promise<boolean>;
  recordCheckSuccess(
    id: string,
    lastPrice: number | null,
    currency: string,
    checkedAtIso: string,
  ): Promise<void>;
  recordCheckFailure(id: string, errorMsg: string, checkedAtIso: string): Promise<void>;
}

export type WorkflowTriggerType =
  | 'manual'
  | 'schedule_wib'
  | 'keyword'
  | 'rss_new'
  | 'web_changed'
  | 'price_below'
  | 'uptime_down';

export type WorkflowStatus = 'draft' | 'active' | 'paused';

export type WorkflowStepAction =
  | 'run_command'
  | 'send_message'
  | 'notify_owner'
  | 'create_todo'
  | 'summarize_ai';

export interface WorkflowStepDef {
  type: WorkflowStepAction;
  command?: string;
  text?: string;
  prompt?: string;
}

export interface AutomationWorkflowRecord {
  id: string;
  shortId: string;
  userId: string;
  chatId: string;
  name: string;
  description: string | null;
  triggerType: WorkflowTriggerType;
  triggerConfig: Record<string, unknown>;
  steps: WorkflowStepDef[];
  status: WorkflowStatus;
  lastRunAt: string | null;
  runCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface WorkflowRunRecord {
  id: string;
  workflowId: string;
  userId: string;
  status: 'success' | 'failed' | 'aborted';
  stepsLog: Array<Record<string, unknown>>;
  errorMessage: string | null;
  startedAt: string;
  finishedAt: string;
}

export interface WorkflowRepository {
  createWorkflow(input: {
    shortId: string;
    userId: string;
    chatId: string;
    name: string;
    description?: string | null;
    triggerType: WorkflowTriggerType;
    triggerConfig?: Record<string, unknown>;
    steps: WorkflowStepDef[];
    status: WorkflowStatus;
  }): Promise<AutomationWorkflowRecord>;
  listByUser(userId: string): Promise<AutomationWorkflowRecord[]>;
  getByUser(userId: string, shortId: string): Promise<AutomationWorkflowRecord | null>;
  listActiveByTrigger(triggerType: WorkflowTriggerType): Promise<AutomationWorkflowRecord[]>;
  setStatus(userId: string, shortId: string, status: WorkflowStatus): Promise<boolean>;
  deleteByUser(userId: string, shortId: string): Promise<boolean>;
  recordRun(input: {
    workflowId: string;
    userId: string;
    status: 'success' | 'failed' | 'aborted';
    stepsLog: Array<Record<string, unknown>>;
    errorMessage?: string | null;
    startedAt: string;
    finishedAt: string;
  }): Promise<WorkflowRunRecord>;
  listRuns(workflowId: string, userId: string, limit?: number): Promise<WorkflowRunRecord[]>;
}

export interface AgentRunRecord {
  id: string;
  userId: string;
  goal: string;
  status: 'completed' | 'max_steps' | 'failed';
  stepsTaken: number;
  trace: Array<Record<string, unknown>>;
  finalAnswer: string | null;
  createdAt: string;
}

export interface AgentRunRepository {
  createRun(input: {
    userId: string;
    goal: string;
    status: 'completed' | 'max_steps' | 'failed';
    stepsTaken: number;
    trace: Array<Record<string, unknown>>;
    finalAnswer: string | null;
  }): Promise<AgentRunRecord>;
  listByUser(userId: string, limit?: number): Promise<AgentRunRecord[]>;
}

export interface AIUserMemoryRecord {
  id: string;
  shortId: string;
  userId: string;
  fact: string;
  createdAt: string;
  updatedAt: string;
}

export interface AIMemoryRepository {
  addMemory(input: { shortId: string; userId: string; fact: string }): Promise<AIUserMemoryRecord>;
  listByUser(userId: string): Promise<AIUserMemoryRecord[]>;
  deleteByUser(userId: string, shortId: string): Promise<boolean>;
  clearByUser(userId: string): Promise<number>;
}

export interface AIPersonaRecord {
  id: string;
  shortId: string;
  userId: string;
  name: string;
  systemPrompt: string;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AIPersonaRepository {
  createPersona(input: {
    shortId: string;
    userId: string;
    name: string;
    systemPrompt: string;
  }): Promise<AIPersonaRecord>;
  listByUser(userId: string): Promise<AIPersonaRecord[]>;
  getActiveByUser(userId: string): Promise<AIPersonaRecord | null>;
  setActiveByUser(userId: string, shortId: string | null): Promise<boolean>;
  deleteByUser(userId: string, shortId: string): Promise<boolean>;
}

export interface DatabaseHealthChecker {
  getStatus(): DatabaseConnectionState;
  ping(): Promise<DatabaseConnectionState>;
  getTableRowCounts?(): Promise<Record<string, number>>;
}

export interface UserXpRecord {
  userId: string;
  xp: number;
  level: number;
  totalCommands: number;
  lastXpAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ProgressionRepository {
  getByUser(userId: string): Promise<UserXpRecord | null>;
  addXp(input: {
    userId: string;
    deltaXp: number;
    newLevel: number;
    incrementCommands?: boolean;
    awardedAtIso?: string;
  }): Promise<UserXpRecord>;
  getLeaderboard(limit?: number): Promise<UserXpRecord[]>;
}

export interface UserInventoryRecord {
  id: string;
  userId: string;
  itemKey: string;
  qty: number;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface InventoryRepository {
  listByUser(userId: string): Promise<UserInventoryRecord[]>;
  getItem(userId: string, itemKey: string): Promise<UserInventoryRecord | null>;
  addItem(input: {
    userId: string;
    itemKey: string;
    qty: number;
    metadata?: Record<string, unknown>;
  }): Promise<UserInventoryRecord>;
  consumeItem(userId: string, itemKey: string, qty: number): Promise<UserInventoryRecord | null>;
}

export interface UserAchievementRecord {
  id: string;
  userId: string;
  achievementKey: string;
  unlockedAt: string;
}

export interface AchievementRepository {
  listByUser(userId: string): Promise<UserAchievementRecord[]>;
  unlock(userId: string, achievementKey: string, unlockedAtIso?: string): Promise<{
    record: UserAchievementRecord;
    newlyUnlocked: boolean;
  }>;
}

export type RpgHeroClass = 'warrior' | 'mage' | 'rogue';

export interface RpgProfileRecord {
  userId: string;
  heroClass: RpgHeroClass;
  hp: number;
  maxHp: number;
  atk: number;
  def: number;
  rpgLevel: number;
  rpgXp: number;
  stamina: number;
  wins: number;
  losses: number;
  lastActionAt: string | null;
  lastStaminaRegenAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface RpgRepository {
  getByUser(userId: string): Promise<RpgProfileRecord | null>;
  createProfile(input: {
    userId: string;
    heroClass: RpgHeroClass;
    hp: number;
    maxHp: number;
    atk: number;
    def: number;
  }): Promise<RpgProfileRecord>;
  updateProfile(
    userId: string,
    patch: Partial<
      Pick<
        RpgProfileRecord,
        | 'heroClass'
        | 'hp'
        | 'maxHp'
        | 'atk'
        | 'def'
        | 'rpgLevel'
        | 'rpgXp'
        | 'stamina'
        | 'wins'
        | 'losses'
        | 'lastActionAt'
        | 'lastStaminaRegenAt'
      >
    >,
  ): Promise<RpgProfileRecord | null>;
}

export interface RepositoryBundle {
  config: ConfigRepository;
  users: UserRepository;
  plugins: PluginStateRepository;
  usageLogs: UsageLogRepository;
  userPreferences: UserPreferenceRepository;
  conversations: ConversationRepository;
  wallets: WalletRepository;
  scheduledTasks: ScheduledTaskRepository;
  stickerPacks: StickerPackRepository;
  uptimeMonitors: UptimeMonitorRepository;
  polls: PollRepository;
  groupSettings: GroupSettingsRepository;
  todos: TodoRepository;
  notes: NoteRepository;
  countdowns: CountdownRepository;
  pomodoros: PomodoroRepository;
  dailyBriefings: DailyBriefingRepository;
  bookmarks: BookmarkRepository;
  habits: HabitRepository;
  expenses: ExpenseRepository;
  journals: JournalRepository;
  clipboards: ClipboardRepository;
  fileVault: FileVaultRepository;
  calendarEvents: CalendarEventRepository;
  voiceNotes: VoiceNoteRepository;
  knowledgeBase: KnowledgeBaseRepository;
  autoReplyRules: AutoReplyRuleRepository;
  keywordTriggers: KeywordTriggerRepository;
  afkStatus: AfkStatusRepository;
  rssSubscriptions: RssSubscriptionRepository;
  webChangeMonitors: WebChangeMonitorRepository;
  priceMonitors: PriceMonitorRepository;
  workflows: WorkflowRepository;
  agentRuns: AgentRunRepository;
  aiMemories: AIMemoryRepository;
  aiPersonas: AIPersonaRepository;
  progression: ProgressionRepository;
  inventory: InventoryRepository;
  achievements: AchievementRepository;
  rpg: RpgRepository;
  health: DatabaseHealthChecker;
}
