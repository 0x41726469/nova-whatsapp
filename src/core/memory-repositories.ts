import { randomUUID } from 'node:crypto';
import type { AIMessage } from './ai.js';
import {
  InMemoryBookmarkRepository,
  InMemoryCountdownRepository,
  InMemoryDailyBriefingRepository,
  InMemoryNoteRepository,
  InMemoryPomodoroRepository,
  InMemoryTodoRepository,
} from './productivity-memory-repositories.js';
import {
  InMemoryClipboardRepository,
  InMemoryExpenseRepository,
  InMemoryFileVaultRepository,
  InMemoryHabitRepository,
  InMemoryJournalRepository,
} from './vault-memory-repositories.js';
import {
  InMemoryAfkStatusRepository,
  InMemoryAutoReplyRuleRepository,
  InMemoryKeywordTriggerRepository,
} from './automation-memory-repositories.js';
import {
  InMemoryPriceMonitorRepository,
  InMemoryRssSubscriptionRepository,
  InMemoryWebChangeMonitorRepository,
} from './automation-monitor-memory-repositories.js';
import {
  InMemoryAgentRunRepository,
  InMemoryWorkflowRepository,
} from './workflow-memory-repositories.js';
import {
  InMemoryAIMemoryRepository,
  InMemoryAIPersonaRepository,
} from './ai-memory-repositories.js';
import {
  InMemoryCalendarEventRepository,
  InMemoryKnowledgeBaseRepository,
  InMemoryVoiceNoteRepository,
} from './smart-memory-repositories.js';
import {
  InMemoryAchievementRepository,
  InMemoryInventoryRepository,
  InMemoryProgressionRepository,
  InMemoryRpgRepository,
} from './progression-memory-repositories.js';
import type {
  BotUserRecord,
  ConfigRepository,
  ConversationRepository,
  CreatePollInput,
  DailyClaimResult,
  DatabaseHealthChecker,
  GroupSettingsRecord,
  GroupSettingsRepository,
  JsonValue,
  LeaderboardEntry,
  PersistedPluginState,
  PluginStateRepository,
  PollRecord,
  PollRepository,
  PollVotesMap,
  RepositoryBundle,
  ScheduledTaskRecord,
  ScheduledTaskRepository,
  StickerPackEntry,
  StickerPackPref,
  StickerPackRecord,
  StickerPackRepository,
  SyncPluginInput,
  TokenTxType,
  TransferResult,
  UpdateGroupSettingsInput,
  UpsertBotUserInput,
  UptimeMonitorRecord,
  UptimeMonitorRepository,
  UsageLogInput,
  UsageLogRepository,
  UsageSummary,
  UserPreferenceRepository,
  UserRepository,
  WalletDetails,
  WalletRepository,
  WalletTransactionRecord,
} from './repositories.js';
import type { DatabaseConnectionState } from './types.js';

class InMemoryConfigRepository implements ConfigRepository {
  private readonly store = new Map<string, JsonValue>();

  async get(key: string): Promise<JsonValue | null> {
    return this.store.get(key) ?? null;
  }

  async set(key: string, value: JsonValue): Promise<void> {
    this.store.set(key, value);
  }
}

class InMemoryUserRepository implements UserRepository {
  private readonly users = new Map<string, BotUserRecord>();

  async upsertMinimalUser(input: UpsertBotUserInput): Promise<BotUserRecord | null> {
    if (!input.phoneNumber && !input.lid) {
      return null;
    }

    const existing = await this.findByIdentity(input.phoneNumber, input.lid);
    const now = new Date().toISOString();

    if (existing) {
      const updated: BotUserRecord = {
        ...existing,
        phoneNumber: input.phoneNumber ?? existing.phoneNumber,
        lid: input.lid ?? existing.lid,
        displayName: input.displayName ?? existing.displayName,
        role: existing.role === 'blocked' ? 'blocked' : input.role,
        lastSeenAt: now,
      };
      this.users.set(existing.id, updated);
      return updated;
    }

    const created: BotUserRecord = {
      id: randomUUID(),
      phoneNumber: input.phoneNumber,
      lid: input.lid,
      displayName: input.displayName,
      role: input.role,
      isActive: true,
      lastSeenAt: now,
    };
    this.users.set(created.id, created);
    return created;
  }

  async findByIdentity(phoneNumber: string | null, lid: string | null): Promise<BotUserRecord | null> {
    for (const user of this.users.values()) {
      if (phoneNumber && user.phoneNumber === phoneNumber) {
        return user;
      }
      if (lid && user.lid === lid) {
        return user;
      }
    }
    return null;
  }

  getAllUsers(): BotUserRecord[] {
    return Array.from(this.users.values());
  }
}

class InMemoryPluginStateRepository implements PluginStateRepository {
  private readonly plugins = new Map<string, PersistedPluginState>();

  async syncPluginMetadata(input: SyncPluginInput): Promise<PersistedPluginState> {
    const existing = this.plugins.get(input.name);
    if (existing) {
      const updated: PersistedPluginState = {
        ...existing,
        version: input.version,
        description: input.description,
        isProtected: input.isProtected,
        enabled: input.isProtected ? true : existing.enabled,
      };
      this.plugins.set(input.name, updated);
      return updated;
    }

    const created: PersistedPluginState = {
      name: input.name,
      version: input.version,
      description: input.description,
      enabled: input.isProtected ? true : input.defaultEnabled,
      isProtected: input.isProtected,
      config: { ...input.defaultConfig },
    };
    this.plugins.set(input.name, created);
    return created;
  }

  async setPluginEnabled(name: string, enabled: boolean): Promise<void> {
    const existing = this.plugins.get(name);
    if (existing) {
      existing.enabled = existing.isProtected ? true : enabled;
    }
  }

  async getPluginConfig(name: string): Promise<Record<string, unknown> | null> {
    return this.plugins.get(name)?.config ?? null;
  }

  async setPluginConfig(name: string, config: Record<string, unknown>): Promise<void> {
    const existing = this.plugins.get(name);
    if (existing) {
      existing.config = { ...config };
    }
  }
}

class InMemoryUsageLogRepository implements UsageLogRepository {
  readonly logs: Array<UsageLogInput & { createdAt: string }> = [];

  async recordCommandUsage(input: UsageLogInput): Promise<void> {
    this.logs.push({ ...input, createdAt: new Date().toISOString() });
  }

  async getSummary(sinceIso: string): Promise<UsageSummary> {
    const sinceMs = Date.parse(sinceIso);
    const filtered = this.logs.filter((l) => Date.parse(l.createdAt) >= sinceMs);
    let successCount = 0;
    let errorCount = 0;
    let totalTokens = 0;
    const modelCounts = new Map<string, number>();
    const cmdCounts = new Map<string, number>();

    for (const log of filtered) {
      if (log.success) successCount += 1;
      else errorCount += 1;

      cmdCounts.set(log.commandName, (cmdCounts.get(log.commandName) ?? 0) + 1);
      const meta = log.metadata as
        | { provider?: string; model?: string; usage?: { totalTokens?: number } }
        | undefined;
      if (meta?.provider && meta?.model) {
        const key = `${meta.provider}/${meta.model}`;
        modelCounts.set(key, (modelCounts.get(key) ?? 0) + 1);
      }
      if (typeof meta?.usage?.totalTokens === 'number') {
        totalTokens += meta.usage.totalTokens;
      }
    }

    const topModels = Array.from(modelCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([model, count]) => ({ model, count }));
    const topCommands = Array.from(cmdCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([command, count]) => ({ command, count }));

    return {
      totalRequests: filtered.length,
      successCount,
      errorCount,
      totalTokens,
      topModels,
      topCommands,
    };
  }
}

class InMemoryUserPreferenceRepository implements UserPreferenceRepository {
  private readonly preferredModels = new Map<string, string | null>();
  private readonly stickerPrefs = new Map<string, StickerPackPref | null>();
  private readonly saveChatHistory = new Map<string, boolean>();
  private readonly activePersonas = new Map<string, string | null>();
  private readonly customPrompts = new Map<string, string | null>();

  async getPreferredModel(userId: string): Promise<string | null> {
    return this.preferredModels.get(userId) ?? null;
  }

  async setPreferredModel(userId: string, model: string | null): Promise<void> {
    this.preferredModels.set(userId, model);
  }

  async getStickerPackPreference(userId: string): Promise<StickerPackPref | null> {
    return this.stickerPrefs.get(userId) ?? null;
  }

  async setStickerPackPreference(userId: string, pref: StickerPackPref | null): Promise<void> {
    this.stickerPrefs.set(userId, pref);
  }

  async getSaveChatHistory(userId: string): Promise<boolean> {
    return this.saveChatHistory.get(userId) ?? true;
  }

  async setSaveChatHistory(userId: string, enabled: boolean): Promise<void> {
    this.saveChatHistory.set(userId, enabled);
  }

  async getActivePersonaKey(userId: string): Promise<string | null> {
    return this.activePersonas.get(userId) ?? null;
  }

  async setActivePersonaKey(userId: string, personaKey: string | null): Promise<void> {
    this.activePersonas.set(userId, personaKey);
  }

  async getCustomSystemPrompt(userId: string): Promise<string | null> {
    return this.customPrompts.get(userId) ?? null;
  }

  async setCustomSystemPrompt(userId: string, prompt: string | null): Promise<void> {
    this.customPrompts.set(userId, prompt);
  }
}

class InMemoryStickerPackRepository implements StickerPackRepository {
  private readonly packs = new Map<string, StickerPackRecord>();

  private key(userId: string, name: string): string {
    return `${userId}::${name.trim().toLowerCase()}`;
  }

  async listPacks(userId: string): Promise<StickerPackRecord[]> {
    return Array.from(this.packs.values()).filter((p) => p.userId === userId);
  }

  async getPack(userId: string, name: string): Promise<StickerPackRecord | null> {
    return this.packs.get(this.key(userId, name)) ?? null;
  }

  async addEntryToPack(input: {
    userId: string;
    name: string;
    author: string;
    entry: StickerPackEntry;
    maxEntries?: number;
  }): Promise<StickerPackRecord> {
    const k = this.key(input.userId, input.name);
    const maxEntries = input.maxEntries ?? 30;
    const existing = this.packs.get(k);
    const now = new Date().toISOString();

    if (existing) {
      const deduped = existing.entries.filter((e) => e.hash !== input.entry.hash);
      deduped.push(input.entry);
      const trimmed = deduped.slice(-maxEntries);
      const updated: StickerPackRecord = {
        ...existing,
        author: input.author,
        entries: trimmed,
        updatedAt: now,
      };
      this.packs.set(k, updated);
      return updated;
    }

    const created: StickerPackRecord = {
      id: randomUUID(),
      userId: input.userId,
      name: input.name.trim(),
      author: input.author,
      entries: [input.entry],
      updatedAt: now,
    };
    this.packs.set(k, created);
    return created;
  }

  async removePack(userId: string, name: string): Promise<boolean> {
    return this.packs.delete(this.key(userId, name));
  }
}

class InMemoryConversationRepository implements ConversationRepository {
  private readonly chatToConvId = new Map<string, string>();
  private readonly messages = new Map<string, AIMessage[]>();

  private makeKey(chatId: string, userId: string | null): string {
    return `${chatId}::${userId ?? 'anon'}`;
  }

  async getOrCreateConversation(input: {
    chatId: string;
    userId: string | null;
    isGroup: boolean;
  }): Promise<string> {
    const key = this.makeKey(input.chatId, input.userId);
    const existing = this.chatToConvId.get(key);
    if (existing) {
      return existing;
    }
    const id = randomUUID();
    this.chatToConvId.set(key, id);
    this.messages.set(id, []);
    return id;
  }

  async getRecentMessages(conversationId: string, limit: number): Promise<AIMessage[]> {
    if (limit <= 0) {
      return [];
    }
    const list = this.messages.get(conversationId) ?? [];
    return list.slice(-limit);
  }

  async appendMessage(input: {
    conversationId: string;
    userId: string | null;
    role: 'user' | 'assistant' | 'system';
    content: string;
  }): Promise<void> {
    const list = this.messages.get(input.conversationId) ?? [];
    list.push({ role: input.role, content: input.content });
    this.messages.set(input.conversationId, list);
  }

  async resetConversation(chatId: string, userId: string | null): Promise<void> {
    const key = this.makeKey(chatId, userId);
    const convId = this.chatToConvId.get(key);
    if (convId) {
      this.messages.delete(convId);
      this.chatToConvId.delete(key);
    }
  }

  async clearAllUserData(userId: string): Promise<number> {
    let deleted = 0;
    const suffix = `::${userId}`;
    for (const [key, convId] of this.chatToConvId.entries()) {
      if (key.endsWith(suffix)) {
        this.messages.delete(convId);
        this.chatToConvId.delete(key);
        deleted += 1;
      }
    }
    return deleted;
  }
}

class InMemoryWalletRepository implements WalletRepository {
  private readonly wallets = new Map<
    string,
    {
      walletId: string;
      userId: string;
      balance: number;
      lifetimeEarned: number;
      lifetimeSpent: number;
      lastDailyAt: number | null;
      transactions: WalletTransactionRecord[];
    }
  >();

  constructor(private readonly userRepo: InMemoryUserRepository) {}

  private ensureWallet(userId: string) {
    let wallet = this.wallets.get(userId);
    if (!wallet) {
      wallet = {
        walletId: randomUUID(),
        userId,
        balance: 0,
        lifetimeEarned: 0,
        lifetimeSpent: 0,
        lastDailyAt: null,
        transactions: [],
      };
      this.wallets.set(userId, wallet);
    }
    return wallet;
  }

  async getWallet(userId: string, recentLimit = 5): Promise<WalletDetails> {
    const wallet = this.ensureWallet(userId);
    return {
      walletId: wallet.walletId,
      userId: wallet.userId,
      balance: wallet.balance,
      lifetimeEarned: wallet.lifetimeEarned,
      lifetimeSpent: wallet.lifetimeSpent,
      lastDailyAt: wallet.lastDailyAt ? new Date(wallet.lastDailyAt).toISOString() : null,
      recentTransactions: wallet.transactions.slice(-recentLimit).reverse(),
    };
  }

  async claimDaily(userId: string, rewardAmount: number): Promise<DailyClaimResult> {
    if (rewardAmount <= 0) {
      throw new Error('Daily reward amount must be positive');
    }
    const wallet = this.ensureWallet(userId);
    const now = Date.now();
    const cooldownMs = 24 * 60 * 60 * 1000;

    if (wallet.lastDailyAt !== null && now - wallet.lastDailyAt < cooldownMs) {
      return {
        claimed: false,
        balance: wallet.balance,
        nextClaimAt: new Date(wallet.lastDailyAt + cooldownMs).toISOString(),
        rewardAmount: 0,
      };
    }

    wallet.balance += rewardAmount;
    wallet.lifetimeEarned += rewardAmount;
    wallet.lastDailyAt = now;
    wallet.transactions.push({
      id: randomUUID(),
      amount: rewardAmount,
      balanceAfter: wallet.balance,
      txType: 'reward',
      reason: 'Daily reward claim',
      createdAt: new Date(now).toISOString(),
    });

    return {
      claimed: true,
      balance: wallet.balance,
      nextClaimAt: new Date(now + cooldownMs).toISOString(),
      rewardAmount,
    };
  }

  async transact(input: {
    userId: string;
    amount: number;
    txType: TokenTxType;
    reason: string;
  }): Promise<{ balance: number; transactionId: string }> {
    if (input.amount === 0) {
      throw new Error('Transaction amount cannot be zero');
    }
    const wallet = this.ensureWallet(input.userId);
    const nextBalance = wallet.balance + input.amount;
    if (nextBalance < 0) {
      throw new Error(`Insufficient balance (current: ${wallet.balance}, delta: ${input.amount})`);
    }

    wallet.balance = nextBalance;
    if (input.amount > 0) {
      wallet.lifetimeEarned += input.amount;
    } else {
      wallet.lifetimeSpent += Math.abs(input.amount);
    }

    const txId = randomUUID();
    wallet.transactions.push({
      id: txId,
      amount: input.amount,
      balanceAfter: wallet.balance,
      txType: input.txType,
      reason: input.reason,
      createdAt: new Date().toISOString(),
    });

    return { balance: wallet.balance, transactionId: txId };
  }

  async transfer(input: {
    fromUserId: string;
    toUserId: string;
    amount: number;
    reason?: string;
  }): Promise<TransferResult> {
    if (input.fromUserId === input.toUserId) {
      throw new Error('Cannot transfer tokens to yourself');
    }
    if (!Number.isInteger(input.amount) || input.amount <= 0) {
      throw new Error('Transfer amount must be a positive integer');
    }

    const fromWallet = this.ensureWallet(input.fromUserId);
    const toWallet = this.ensureWallet(input.toUserId);

    if (fromWallet.balance < input.amount) {
      throw new Error(`Insufficient balance (current: ${fromWallet.balance}, required: ${input.amount})`);
    }

    const reason = input.reason ?? 'User transfer';
    const nowIso = new Date().toISOString();

    fromWallet.balance -= input.amount;
    fromWallet.lifetimeSpent += input.amount;
    fromWallet.transactions.push({
      id: randomUUID(),
      amount: -input.amount,
      balanceAfter: fromWallet.balance,
      txType: 'debit',
      reason,
      createdAt: nowIso,
    });

    toWallet.balance += input.amount;
    toWallet.lifetimeEarned += input.amount;
    toWallet.transactions.push({
      id: randomUUID(),
      amount: input.amount,
      balanceAfter: toWallet.balance,
      txType: 'credit',
      reason,
      createdAt: nowIso,
    });

    return {
      fromBalance: fromWallet.balance,
      toBalance: toWallet.balance,
    };
  }

  async getLeaderboard(limit = 10): Promise<LeaderboardEntry[]> {
    const usersById = new Map(this.userRepo.getAllUsers().map((u) => [u.id, u]));
    return Array.from(this.wallets.values())
      .sort((a, b) => b.balance - a.balance)
      .slice(0, limit)
      .map((w) => {
        const user = usersById.get(w.userId);
        return {
          userId: w.userId,
          displayName: user?.displayName ?? null,
          phoneNumber: user?.phoneNumber ?? null,
          balance: w.balance,
        };
      });
  }
}

class InMemoryScheduledTaskRepository implements ScheduledTaskRepository {
  private readonly tasks = new Map<string, ScheduledTaskRecord>();

  async createTask(input: {
    userId: string | null;
    chatId: string;
    taskType: string;
    payload: Record<string, unknown>;
    runAt: Date;
    recurrenceRule?: string | null;
  }): Promise<ScheduledTaskRecord> {
    const now = new Date().toISOString();
    const task: ScheduledTaskRecord = {
      id: randomUUID(),
      userId: input.userId,
      chatId: input.chatId,
      taskType: input.taskType,
      payload: input.payload,
      runAt: input.runAt.toISOString(),
      status: 'pending',
      attempts: 0,
      lastError: null,
      recurrenceRule: input.recurrenceRule ?? null,
      isPaused: false,
      lastRunAt: null,
      createdAt: now,
      updatedAt: now,
    };
    this.tasks.set(task.id, task);
    return task;
  }

  async countActiveByUser(userId: string): Promise<number> {
    let count = 0;
    for (const task of this.tasks.values()) {
      if (task.userId === userId && (task.status === 'pending' || task.status === 'processing')) {
        count += 1;
      }
    }
    return count;
  }

  async listActiveByUser(userId: string): Promise<ScheduledTaskRecord[]> {
    return Array.from(this.tasks.values())
      .filter((t) => t.userId === userId && (t.status === 'pending' || t.status === 'processing'))
      .sort((a, b) => new Date(a.runAt).getTime() - new Date(b.runAt).getTime());
  }

  async listRecurringByUser(userId: string): Promise<ScheduledTaskRecord[]> {
    return Array.from(this.tasks.values())
      .filter(
        (t) =>
          t.userId === userId &&
          Boolean(t.recurrenceRule) &&
          t.status !== 'cancelled' &&
          t.status !== 'failed',
      )
      .sort((a, b) => new Date(a.runAt).getTime() - new Date(b.runAt).getTime());
  }

  async setRecurringPaused(
    taskIdOrPrefix: string,
    userId: string,
    isPaused: boolean,
  ): Promise<boolean> {
    const needle = taskIdOrPrefix.trim().toLowerCase();
    for (const task of this.tasks.values()) {
      if (
        task.userId === userId &&
        Boolean(task.recurrenceRule) &&
        task.status !== 'cancelled' &&
        (task.id.toLowerCase() === needle || task.id.toLowerCase().startsWith(needle))
      ) {
        task.isPaused = isPaused;
        task.updatedAt = new Date().toISOString();
        return true;
      }
    }
    return false;
  }

  async rescheduleRecurringTask(taskId: string, nextRunAt: Date, lastRunAt: Date): Promise<void> {
    const task = this.tasks.get(taskId);
    if (task) {
      task.status = 'pending';
      task.attempts = 0;
      task.lastError = null;
      task.runAt = nextRunAt.toISOString();
      task.lastRunAt = lastRunAt.toISOString();
      task.updatedAt = new Date().toISOString();
    }
  }

  async cancelByUser(taskIdOrPrefix: string, userId: string): Promise<boolean> {
    const needle = taskIdOrPrefix.trim().toLowerCase();
    for (const task of this.tasks.values()) {
      if (
        task.userId === userId &&
        task.status === 'pending' &&
        (task.id.toLowerCase() === needle || task.id.toLowerCase().startsWith(needle))
      ) {
        task.status = 'cancelled';
        task.updatedAt = new Date().toISOString();
        return true;
      }
    }
    return false;
  }

  async claimDueTasks(limit = 10): Promise<ScheduledTaskRecord[]> {
    const now = Date.now();
    const due = Array.from(this.tasks.values())
      .filter(
        (t) =>
          t.status === 'pending' &&
          !t.isPaused &&
          new Date(t.runAt).getTime() <= now,
      )
      .sort((a, b) => new Date(a.runAt).getTime() - new Date(b.runAt).getTime())
      .slice(0, limit);

    for (const task of due) {
      task.status = 'processing';
      task.attempts += 1;
      task.updatedAt = new Date().toISOString();
    }

    return due.map((t) => ({ ...t }));
  }

  async markSent(taskId: string): Promise<void> {
    const task = this.tasks.get(taskId);
    if (task) {
      task.status = 'sent';
      task.lastError = null;
      task.updatedAt = new Date().toISOString();
    }
  }

  async markFailed(taskId: string, errorMessage: string): Promise<void> {
    const task = this.tasks.get(taskId);
    if (task) {
      task.status = 'failed';
      task.lastError = errorMessage;
      task.updatedAt = new Date().toISOString();
    }
  }

  async getStatusCounts(): Promise<Record<string, number>> {
    const counts: Record<string, number> = {
      pending: 0,
      processing: 0,
      sent: 0,
      failed: 0,
      cancelled: 0,
    };
    for (const task of this.tasks.values()) {
      counts[task.status] = (counts[task.status] ?? 0) + 1;
    }
    return counts;
  }

  async recoverStaleProcessingTasks(
    staleBeforeIso: string,
    maxAttempts = 3,
  ): Promise<{ recoveredPending: number; markedFailed: number }> {
    const threshold = new Date(staleBeforeIso).getTime();
    if (Number.isNaN(threshold)) {
      return { recoveredPending: 0, markedFailed: 0 };
    }

    let recoveredPending = 0;
    let markedFailed = 0;
    const nowIso = new Date().toISOString();

    for (const task of this.tasks.values()) {
      if (task.status !== 'processing') {
        continue;
      }
      const updatedMs = new Date(task.updatedAt ?? task.createdAt).getTime();
      if (updatedMs > threshold) {
        continue;
      }

      if (task.attempts >= maxAttempts) {
        task.status = 'failed';
        task.lastError = 'Recovered stale processing task after max attempts';
        task.updatedAt = nowIso;
        markedFailed += 1;
      } else {
        task.status = 'pending';
        task.lastError = 'Recovered from stale processing state';
        task.updatedAt = nowIso;
        recoveredPending += 1;
      }
    }

    return { recoveredPending, markedFailed };
  }
}

class InMemoryUptimeMonitorRepository implements UptimeMonitorRepository {
  private readonly monitors = new Map<string, UptimeMonitorRecord>();

  async createMonitor(input: {
    userId: string;
    chatId: string;
    target: string;
    intervalMinutes: number;
  }): Promise<UptimeMonitorRecord> {
    const now = new Date().toISOString();
    const record: UptimeMonitorRecord = {
      id: randomUUID(),
      userId: input.userId,
      chatId: input.chatId,
      target: input.target,
      intervalMinutes: input.intervalMinutes,
      isActive: true,
      lastStatus: 'unknown',
      lastStatusCode: null,
      lastLatencyMs: null,
      avgLatencyMs: null,
      minLatencyMs: null,
      maxLatencyMs: null,
      totalChecks: 0,
      totalUp: 0,
      lastError: null,
      nextCheckAt: now,
      lastCheckedAt: null,
      createdAt: now,
    };
    this.monitors.set(record.id, record);
    return { ...record };
  }

  async countActiveByUser(userId: string): Promise<number> {
    let count = 0;
    for (const m of this.monitors.values()) {
      if (m.userId === userId && m.isActive) {
        count += 1;
      }
    }
    return count;
  }

  async listByUser(userId: string): Promise<UptimeMonitorRecord[]> {
    return Array.from(this.monitors.values())
      .filter((m) => m.userId === userId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((m) => ({ ...m }));
  }

  async findByIdOrPrefix(idOrPrefix: string): Promise<UptimeMonitorRecord | null> {
    const needle = idOrPrefix.trim().toLowerCase();
    for (const m of this.monitors.values()) {
      if (m.id.toLowerCase() === needle || m.id.toLowerCase().startsWith(needle)) {
        return { ...m };
      }
    }
    return null;
  }

  async setActive(id: string, isActive: boolean): Promise<boolean> {
    const m = this.monitors.get(id);
    if (!m) return false;
    m.isActive = isActive;
    if (isActive) {
      m.nextCheckAt = new Date().toISOString();
    }
    return true;
  }

  async remove(id: string): Promise<boolean> {
    return this.monitors.delete(id);
  }

  async claimDueMonitors(limit = 10): Promise<UptimeMonitorRecord[]> {
    const nowMs = Date.now();
    const due = Array.from(this.monitors.values())
      .filter((m) => m.isActive && new Date(m.nextCheckAt).getTime() <= nowMs)
      .sort((a, b) => new Date(a.nextCheckAt).getTime() - new Date(b.nextCheckAt).getTime())
      .slice(0, limit);

    return due.map((m) => {
      const snapshot = { ...m };
      m.nextCheckAt = new Date(nowMs + m.intervalMinutes * 60_000).toISOString();
      return snapshot;
    });
  }

  async recordCheckResult(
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
  ): Promise<void> {
    const m = this.monitors.get(id);
    if (!m) return;
    m.lastStatus = result.status;
    m.lastStatusCode = result.statusCode;
    m.lastLatencyMs = result.latencyMs;
    m.avgLatencyMs = result.avgLatencyMs;
    m.minLatencyMs = result.minLatencyMs;
    m.maxLatencyMs = result.maxLatencyMs;
    m.totalChecks = result.totalChecks;
    m.totalUp = result.totalUp;
    m.lastError = result.lastError;
    m.lastCheckedAt = result.checkedAt.toISOString();
  }

  async getSummaryCounts(): Promise<{ total: number; active: number; down: number }> {
    let total = 0;
    let active = 0;
    let down = 0;
    for (const m of this.monitors.values()) {
      total += 1;
      if (m.isActive) active += 1;
      if (m.isActive && m.lastStatus === 'down') down += 1;
    }
    return { total, active, down };
  }
}

class InMemoryPollRepository implements PollRepository {
  private readonly polls = new Map<string, PollRecord>();

  async createPoll(input: CreatePollInput): Promise<PollRecord> {
    const now = new Date().toISOString();
    const record: PollRecord = {
      id: randomUUID(),
      shortId: input.shortId,
      chatId: input.chatId,
      messageId: input.messageId,
      creatorJid: input.creatorJid,
      question: input.question,
      options: [...input.options],
      selectableCount: input.selectableCount,
      pollEncKeyB64: input.pollEncKeyB64 ?? null,
      rawMessageJson: input.rawMessageJson ?? null,
      votesJson: {},
      isClosed: false,
      createdBy: input.createdBy ?? null,
      createdAt: now,
      updatedAt: now,
    };
    this.polls.set(record.id, record);
    return { ...record, options: [...record.options], votesJson: { ...record.votesJson } };
  }

  async findByShortId(shortId: string): Promise<PollRecord | null> {
    const needle = shortId.trim().toLowerCase();
    for (const poll of this.polls.values()) {
      if (poll.shortId.toLowerCase() === needle) {
        return { ...poll, options: [...poll.options], votesJson: { ...poll.votesJson } };
      }
    }
    return null;
  }

  async findByMessageId(messageId: string): Promise<PollRecord | null> {
    for (const poll of this.polls.values()) {
      if (poll.messageId === messageId) {
        return { ...poll, options: [...poll.options], votesJson: { ...poll.votesJson } };
      }
    }
    return null;
  }

  async listByChat(chatId: string, limit = 5): Promise<PollRecord[]> {
    return Array.from(this.polls.values())
      .filter((p) => p.chatId === chatId)
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
      .slice(0, limit)
      .map((p) => ({ ...p, options: [...p.options], votesJson: { ...p.votesJson } }));
  }

  async updateVotes(messageId: string, votes: PollVotesMap): Promise<void> {
    for (const poll of this.polls.values()) {
      if (poll.messageId === messageId) {
        poll.votesJson = { ...votes };
        poll.updatedAt = new Date().toISOString();
        return;
      }
    }
  }

  async closePoll(shortId: string): Promise<boolean> {
    const needle = shortId.trim().toLowerCase();
    for (const poll of this.polls.values()) {
      if (poll.shortId.toLowerCase() === needle) {
        poll.isClosed = true;
        poll.updatedAt = new Date().toISOString();
        return true;
      }
    }
    return false;
  }
}

class InMemoryGroupSettingsRepository implements GroupSettingsRepository {
  private readonly settings = new Map<string, GroupSettingsRecord>();

  async getByChatId(chatId: string): Promise<GroupSettingsRecord | null> {
    const existing = this.settings.get(chatId);
    return existing ? { ...existing } : null;
  }

  async upsertSettings(
    chatId: string,
    input: UpdateGroupSettingsInput,
  ): Promise<GroupSettingsRecord> {
    const now = new Date().toISOString();
    const prev = this.settings.get(chatId);
    const next: GroupSettingsRecord = {
      chatId,
      welcomeEnabled: input.welcomeEnabled ?? prev?.welcomeEnabled ?? false,
      welcomeMessage:
        input.welcomeMessage !== undefined ? input.welcomeMessage : (prev?.welcomeMessage ?? null),
      leaveEnabled: input.leaveEnabled ?? prev?.leaveEnabled ?? false,
      eventsEnabled: input.eventsEnabled ?? prev?.eventsEnabled ?? false,
      interactiveEnabled: input.interactiveEnabled ?? prev?.interactiveEnabled ?? true,
      updatedBy: input.updatedBy !== undefined ? input.updatedBy : (prev?.updatedBy ?? null),
      createdAt: prev?.createdAt ?? now,
      updatedAt: now,
    };
    this.settings.set(chatId, next);
    return { ...next };
  }
}

class DisabledDatabaseHealthChecker implements DatabaseHealthChecker {
  getStatus(): DatabaseConnectionState {
    return 'disabled';
  }

  async ping(): Promise<DatabaseConnectionState> {
    return 'disabled';
  }
}

export function createInMemoryRepositories(): RepositoryBundle {
  const userRepo = new InMemoryUserRepository();
  return {
    config: new InMemoryConfigRepository(),
    users: userRepo,
    plugins: new InMemoryPluginStateRepository(),
    usageLogs: new InMemoryUsageLogRepository(),
    userPreferences: new InMemoryUserPreferenceRepository(),
    conversations: new InMemoryConversationRepository(),
    wallets: new InMemoryWalletRepository(userRepo),
    scheduledTasks: new InMemoryScheduledTaskRepository(),
    stickerPacks: new InMemoryStickerPackRepository(),
    uptimeMonitors: new InMemoryUptimeMonitorRepository(),
    polls: new InMemoryPollRepository(),
    groupSettings: new InMemoryGroupSettingsRepository(),
    todos: new InMemoryTodoRepository(),
    notes: new InMemoryNoteRepository(),
    countdowns: new InMemoryCountdownRepository(),
    pomodoros: new InMemoryPomodoroRepository(),
    dailyBriefings: new InMemoryDailyBriefingRepository(),
    bookmarks: new InMemoryBookmarkRepository(),
    habits: new InMemoryHabitRepository(),
    expenses: new InMemoryExpenseRepository(),
    journals: new InMemoryJournalRepository(),
    clipboards: new InMemoryClipboardRepository(),
    fileVault: new InMemoryFileVaultRepository(),
    calendarEvents: new InMemoryCalendarEventRepository(),
    voiceNotes: new InMemoryVoiceNoteRepository(),
    knowledgeBase: new InMemoryKnowledgeBaseRepository(),
    autoReplyRules: new InMemoryAutoReplyRuleRepository(),
    keywordTriggers: new InMemoryKeywordTriggerRepository(),
    afkStatus: new InMemoryAfkStatusRepository(),
    rssSubscriptions: new InMemoryRssSubscriptionRepository(),
    webChangeMonitors: new InMemoryWebChangeMonitorRepository(),
    priceMonitors: new InMemoryPriceMonitorRepository(),
    workflows: new InMemoryWorkflowRepository(),
    agentRuns: new InMemoryAgentRunRepository(),
    aiMemories: new InMemoryAIMemoryRepository(),
    aiPersonas: new InMemoryAIPersonaRepository(),
    progression: new InMemoryProgressionRepository(),
    inventory: new InMemoryInventoryRepository(),
    achievements: new InMemoryAchievementRepository(),
    rpg: new InMemoryRpgRepository(),
    health: new DisabledDatabaseHealthChecker(),
  };
}
