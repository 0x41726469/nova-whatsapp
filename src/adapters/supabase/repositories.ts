import type { AIMessage } from '../../core/ai.js';
import type {
  BotUserRecord,
  ConfigRepository,
  ConversationRepository,
  CreatePollInput,
  DailyClaimResult,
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
} from '../../core/repositories.js';
import type { AppLogger } from '../../utils/logger.js';
import type { SupabaseClientWrapper, TypedSupabaseClient } from './client.js';
import type { Database } from './database.types.js';
import {
  SupabaseBookmarkRepository,
  SupabaseCountdownRepository,
  SupabaseDailyBriefingRepository,
  SupabaseNoteRepository,
  SupabasePomodoroRepository,
  SupabaseTodoRepository,
} from './productivity-repositories.js';
import {
  SupabasePriceMonitorRepository,
  SupabaseRssSubscriptionRepository,
  SupabaseWebChangeMonitorRepository,
} from './automation-monitor-repositories.js';
import {
  SupabaseAgentRunRepository,
  SupabaseWorkflowRepository,
} from './workflow-repositories.js';
import {
  SupabaseAIMemoryRepository,
  SupabaseAIPersonaRepository,
} from './ai-repositories.js';
import {
  SupabaseClipboardRepository,
  SupabaseExpenseRepository,
  SupabaseFileVaultRepository,
  SupabaseHabitRepository,
  SupabaseJournalRepository,
} from './vault-repositories.js';
import {
  SupabaseAfkStatusRepository,
  SupabaseAutoReplyRuleRepository,
  SupabaseKeywordTriggerRepository,
} from './automation-repositories.js';
import {
  SupabaseCalendarEventRepository,
  SupabaseKnowledgeBaseRepository,
  SupabaseVoiceNoteRepository,
} from './smart-repositories.js';
import {
  SupabaseAchievementRepository,
  SupabaseInventoryRepository,
  SupabaseProgressionRepository,
  SupabaseRpgRepository,
} from './progression-repositories.js';

type BotUserRow = Database['public']['Tables']['bot_users']['Row'];

function mapUserRow(row: BotUserRow): BotUserRecord {
  return {
    id: row.id,
    phoneNumber: row.phone_number,
    lid: row.lid,
    displayName: row.display_name,
    role: row.role,
    isActive: row.is_active,
    lastSeenAt: row.last_seen_at,
  };
}

class SupabaseConfigRepository implements ConfigRepository {
  constructor(private readonly client: TypedSupabaseClient) {}

  async get(key: string): Promise<JsonValue | null> {
    const { data, error } = await this.client
      .from('bot_config')
      .select('value')
      .eq('key', key)
      .maybeSingle();

    if (error) {
      throw new Error(`Supabase bot_config.get failed: ${error.message}`);
    }
    return data?.value ?? null;
  }

  async set(key: string, value: JsonValue, description?: string): Promise<void> {
    const { error } = await this.client
      .from('bot_config')
      .upsert(
        {
          key,
          value,
          ...(description !== undefined ? { description } : {}),
        },
        { onConflict: 'key' },
      );

    if (error) {
      throw new Error(`Supabase bot_config.set failed: ${error.message}`);
    }
  }
}

class SupabaseUserRepository implements UserRepository {
  constructor(private readonly client: TypedSupabaseClient) {}

  async findByIdentity(phoneNumber: string | null, lid: string | null): Promise<BotUserRecord | null> {
    if (phoneNumber) {
      const { data, error } = await this.client
        .from('bot_users')
        .select('*')
        .eq('phone_number', phoneNumber)
        .maybeSingle();

      if (error) {
        throw new Error(`Supabase bot_users lookup by phone failed: ${error.message}`);
      }
      if (data) {
        return mapUserRow(data);
      }
    }

    if (lid) {
      const { data, error } = await this.client
        .from('bot_users')
        .select('*')
        .eq('lid', lid)
        .maybeSingle();

      if (error) {
        throw new Error(`Supabase bot_users lookup by lid failed: ${error.message}`);
      }
      if (data) {
        return mapUserRow(data);
      }
    }

    return null;
  }

  async upsertMinimalUser(input: UpsertBotUserInput): Promise<BotUserRecord | null> {
    if (!input.phoneNumber && !input.lid) {
      return null;
    }

    const existing = await this.findByIdentity(input.phoneNumber, input.lid);
    const now = new Date().toISOString();

    if (existing) {
      const { data, error } = await this.client
        .from('bot_users')
        .update({
          phone_number: input.phoneNumber ?? existing.phoneNumber,
          lid: input.lid ?? existing.lid,
          display_name: input.displayName ?? existing.displayName,
          role: existing.role === 'blocked' ? 'blocked' : input.role,
          last_seen_at: now,
        })
        .eq('id', existing.id)
        .select('*')
        .single();

      if (error) {
        throw new Error(`Supabase bot_users update failed: ${error.message}`);
      }
      return mapUserRow(data);
    }

    const { data, error } = await this.client
      .from('bot_users')
      .insert({
        phone_number: input.phoneNumber,
        lid: input.lid,
        display_name: input.displayName,
        role: input.role,
        last_seen_at: now,
      })
      .select('*')
      .single();

    if (error) {
      throw new Error(`Supabase bot_users insert failed: ${error.message}`);
    }
    return mapUserRow(data);
  }
}

class SupabasePluginStateRepository implements PluginStateRepository {
  constructor(private readonly client: TypedSupabaseClient) {}

  async syncPluginMetadata(input: SyncPluginInput): Promise<PersistedPluginState> {
    const { data: existing, error: selectError } = await this.client
      .from('plugin_registry')
      .select('*')
      .eq('name', input.name)
      .maybeSingle();

    if (selectError) {
      throw new Error(`Supabase plugin_registry select failed: ${selectError.message}`);
    }

    let pluginRowId: string;
    let enabled: boolean;

    if (existing) {
      enabled = input.isProtected ? true : existing.enabled;
      const { data: updated, error: updateError } = await this.client
        .from('plugin_registry')
        .update({
          version: input.version,
          description: input.description,
          is_protected: input.isProtected,
          enabled,
        })
        .eq('id', existing.id)
        .select('*')
        .single();

      if (updateError) {
        throw new Error(`Supabase plugin_registry update failed: ${updateError.message}`);
      }
      pluginRowId = updated.id;
    } else {
      enabled = input.isProtected ? true : input.defaultEnabled;
      const { data: inserted, error: insertError } = await this.client
        .from('plugin_registry')
        .insert({
          name: input.name,
          version: input.version,
          description: input.description,
          enabled,
          is_protected: input.isProtected,
        })
        .select('*')
        .single();

      if (insertError) {
        throw new Error(`Supabase plugin_registry insert failed: ${insertError.message}`);
      }
      pluginRowId = inserted.id;
    }

    const { data: existingSettings, error: settingsSelectError } = await this.client
      .from('plugin_settings')
      .select('*')
      .eq('plugin_id', pluginRowId)
      .maybeSingle();

    if (settingsSelectError) {
      throw new Error(`Supabase plugin_settings select failed: ${settingsSelectError.message}`);
    }

    let config: Record<string, unknown>;
    if (existingSettings) {
      config = existingSettings.config;
    } else {
      const { data: insertedSettings, error: settingsInsertError } = await this.client
        .from('plugin_settings')
        .insert({
          plugin_id: pluginRowId,
          config: input.defaultConfig,
        })
        .select('*')
        .single();

      if (settingsInsertError) {
        throw new Error(`Supabase plugin_settings insert failed: ${settingsInsertError.message}`);
      }
      config = insertedSettings.config;
    }

    return {
      name: input.name,
      version: input.version,
      description: input.description,
      enabled,
      isProtected: input.isProtected,
      config,
    };
  }

  async setPluginEnabled(name: string, enabled: boolean): Promise<void> {
    const { error } = await this.client
      .from('plugin_registry')
      .update({ enabled })
      .eq('name', name);

    if (error) {
      throw new Error(`Supabase plugin_registry setPluginEnabled failed: ${error.message}`);
    }
  }

  async getPluginConfig(name: string): Promise<Record<string, unknown> | null> {
    const { data: pluginRow, error: pluginError } = await this.client
      .from('plugin_registry')
      .select('id')
      .eq('name', name)
      .maybeSingle();

    if (pluginError) {
      throw new Error(`Supabase plugin_registry lookup failed: ${pluginError.message}`);
    }
    if (!pluginRow) {
      return null;
    }

    const { data: settingsRow, error: settingsError } = await this.client
      .from('plugin_settings')
      .select('config')
      .eq('plugin_id', pluginRow.id)
      .maybeSingle();

    if (settingsError) {
      throw new Error(`Supabase plugin_settings lookup failed: ${settingsError.message}`);
    }
    return settingsRow?.config ?? null;
  }

  async setPluginConfig(name: string, config: Record<string, unknown>): Promise<void> {
    const { data: pluginRow, error: pluginError } = await this.client
      .from('plugin_registry')
      .select('id')
      .eq('name', name)
      .maybeSingle();

    if (pluginError) {
      throw new Error(`Supabase plugin_registry lookup failed: ${pluginError.message}`);
    }
    if (!pluginRow) {
      throw new Error(`Plugin "${name}" does not exist in plugin_registry`);
    }

    const { error } = await this.client
      .from('plugin_settings')
      .upsert(
        {
          plugin_id: pluginRow.id,
          config,
        },
        { onConflict: 'plugin_id' },
      );

    if (error) {
      throw new Error(`Supabase plugin_settings upsert failed: ${error.message}`);
    }
  }
}

class SupabaseUsageLogRepository implements UsageLogRepository {
  constructor(
    private readonly client: TypedSupabaseClient,
    private readonly logger: AppLogger,
  ) {}

  async recordCommandUsage(input: UsageLogInput): Promise<void> {
    const { error } = await this.client.from('usage_logs').insert({
      user_id: input.userId,
      command_name: input.commandName,
      plugin_name: input.pluginName,
      chat_id: input.chatId,
      is_group: input.isGroup,
      success: input.success,
      duration_ms: input.durationMs,
      error_message: input.errorMessage ?? null,
      ...(input.metadata ? { metadata: input.metadata } : {}),
    });

    if (error) {
      this.logger.warn({ code: error.code, message: error.message }, 'Failed to insert usage_logs');
      throw new Error(`Supabase usage_logs insert failed: ${error.message}`);
    }
  }

  async getSummary(sinceIso: string): Promise<UsageSummary> {
    const { data, error } = await this.client
      .from('usage_logs')
      .select('command_name, success, metadata')
      .gte('created_at', sinceIso)
      .order('created_at', { ascending: false })
      .limit(2000);

    if (error) {
      throw new Error(`Supabase usage_logs summary failed: ${error.message}`);
    }

    let successCount = 0;
    let errorCount = 0;
    let totalTokens = 0;
    const modelCounts = new Map<string, number>();
    const cmdCounts = new Map<string, number>();

    for (const row of data ?? []) {
      if (row.success) successCount += 1;
      else errorCount += 1;
      cmdCounts.set(row.command_name, (cmdCounts.get(row.command_name) ?? 0) + 1);

      const meta = row.metadata as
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

    return {
      totalRequests: (data ?? []).length,
      successCount,
      errorCount,
      totalTokens,
      topModels: Array.from(modelCounts.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5)
        .map(([model, count]) => ({ model, count })),
      topCommands: Array.from(cmdCounts.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5)
        .map(([command, count]) => ({ command, count })),
    };
  }
}

class SupabaseUserPreferenceRepository implements UserPreferenceRepository {
  constructor(private readonly client: TypedSupabaseClient) {}

  async getPreferredModel(userId: string): Promise<string | null> {
    const { data, error } = await this.client
      .from('user_preferences')
      .select('preferred_model')
      .eq('user_id', userId)
      .maybeSingle();

    if (error) {
      throw new Error(`Supabase user_preferences lookup failed: ${error.message}`);
    }
    return data?.preferred_model ?? null;
  }

  async setPreferredModel(userId: string, model: string | null): Promise<void> {
    const { error } = await this.client
      .from('user_preferences')
      .upsert(
        {
          user_id: userId,
          preferred_model: model,
        },
        { onConflict: 'user_id' },
      );

    if (error) {
      throw new Error(`Supabase user_preferences upsert failed: ${error.message}`);
    }
  }

  async getStickerPackPreference(userId: string): Promise<StickerPackPref | null> {
    const { data, error } = await this.client
      .from('user_preferences')
      .select('sticker_pack_name, sticker_pack_author')
      .eq('user_id', userId)
      .maybeSingle();

    if (error) {
      throw new Error(`Supabase user_preferences sticker pref lookup failed: ${error.message}`);
    }
    if (!data?.sticker_pack_name) {
      return null;
    }
    return {
      packName: data.sticker_pack_name,
      author: data.sticker_pack_author ?? 'nova-bot',
    };
  }

  async setStickerPackPreference(userId: string, pref: StickerPackPref | null): Promise<void> {
    const { error } = await this.client
      .from('user_preferences')
      .upsert(
        {
          user_id: userId,
          sticker_pack_name: pref?.packName ?? null,
          sticker_pack_author: pref?.author ?? null,
        },
        { onConflict: 'user_id' },
      );

    if (error) {
      throw new Error(`Supabase user_preferences sticker pref upsert failed: ${error.message}`);
    }
  }

  async getSaveChatHistory(userId: string): Promise<boolean> {
    const { data, error } = await this.client
      .from('user_preferences')
      .select('save_chat_history')
      .eq('user_id', userId)
      .maybeSingle();

    if (error) {
      throw new Error(`Supabase user_preferences privacy lookup failed: ${error.message}`);
    }
    return data?.save_chat_history ?? true;
  }

  async setSaveChatHistory(userId: string, enabled: boolean): Promise<void> {
    const { error } = await this.client
      .from('user_preferences')
      .upsert(
        {
          user_id: userId,
          save_chat_history: enabled,
        },
        { onConflict: 'user_id' },
      );

    if (error) {
      throw new Error(`Supabase user_preferences privacy upsert failed: ${error.message}`);
    }
  }

  async getActivePersonaKey(userId: string): Promise<string | null> {
    const { data, error } = await this.client
      .from('user_preferences')
      .select('active_persona_key')
      .eq('user_id', userId)
      .maybeSingle();
    if (error) throw new Error(`Supabase active_persona_key lookup failed: ${error.message}`);
    return data?.active_persona_key ?? null;
  }

  async setActivePersonaKey(userId: string, personaKey: string | null): Promise<void> {
    const { error } = await this.client
      .from('user_preferences')
      .upsert({ user_id: userId, active_persona_key: personaKey }, { onConflict: 'user_id' });
    if (error) throw new Error(`Supabase active_persona_key upsert failed: ${error.message}`);
  }

  async getCustomSystemPrompt(userId: string): Promise<string | null> {
    const { data, error } = await this.client
      .from('user_preferences')
      .select('custom_system_prompt')
      .eq('user_id', userId)
      .maybeSingle();
    if (error) throw new Error(`Supabase custom_system_prompt lookup failed: ${error.message}`);
    return data?.custom_system_prompt ?? null;
  }

  async setCustomSystemPrompt(userId: string, prompt: string | null): Promise<void> {
    const { error } = await this.client
      .from('user_preferences')
      .upsert({ user_id: userId, custom_system_prompt: prompt }, { onConflict: 'user_id' });
    if (error) throw new Error(`Supabase custom_system_prompt upsert failed: ${error.message}`);
  }
}

class SupabaseStickerPackRepository implements StickerPackRepository {
  constructor(private readonly client: TypedSupabaseClient) {}

  private mapRow(row: Database['public']['Tables']['sticker_packs']['Row']): StickerPackRecord {
    return {
      id: row.id,
      userId: row.user_id,
      name: row.name,
      author: row.author,
      entries: Array.isArray(row.entries) ? row.entries : [],
      updatedAt: row.updated_at,
    };
  }

  async listPacks(userId: string): Promise<StickerPackRecord[]> {
    const { data, error } = await this.client
      .from('sticker_packs')
      .select('*')
      .eq('user_id', userId)
      .order('updated_at', { ascending: false });

    if (error) {
      throw new Error(`Supabase sticker_packs list failed: ${error.message}`);
    }
    return (data ?? []).map((row) => this.mapRow(row));
  }

  async getPack(userId: string, name: string): Promise<StickerPackRecord | null> {
    const { data, error } = await this.client
      .from('sticker_packs')
      .select('*')
      .eq('user_id', userId)
      .ilike('name', name.trim())
      .maybeSingle();

    if (error) {
      throw new Error(`Supabase sticker_packs get failed: ${error.message}`);
    }
    return data ? this.mapRow(data) : null;
  }

  async addEntryToPack(input: {
    userId: string;
    name: string;
    author: string;
    entry: StickerPackEntry;
    maxEntries?: number;
  }): Promise<StickerPackRecord> {
    const maxEntries = input.maxEntries ?? 30;
    const existing = await this.getPack(input.userId, input.name);
    if (existing) {
      const deduped = existing.entries.filter((e) => e.hash !== input.entry.hash);
      deduped.push(input.entry);
      const trimmed = deduped.slice(-maxEntries);
      const { data, error } = await this.client
        .from('sticker_packs')
        .update({ author: input.author, entries: trimmed })
        .eq('id', existing.id)
        .select('*')
        .single();

      if (error) {
        throw new Error(`Supabase sticker_packs update failed: ${error.message}`);
      }
      return this.mapRow(data);
    }

    const { data, error } = await this.client
      .from('sticker_packs')
      .insert({
        user_id: input.userId,
        name: input.name.trim(),
        author: input.author,
        entries: [input.entry],
      })
      .select('*')
      .single();

    if (error) {
      throw new Error(`Supabase sticker_packs insert failed: ${error.message}`);
    }
    return this.mapRow(data);
  }

  async removePack(userId: string, name: string): Promise<boolean> {
    const existing = await this.getPack(userId, name);
    if (!existing) {
      return false;
    }
    const { error } = await this.client.from('sticker_packs').delete().eq('id', existing.id);
    if (error) {
      throw new Error(`Supabase sticker_packs delete failed: ${error.message}`);
    }
    return true;
  }
}

class SupabaseConversationRepository implements ConversationRepository {
  constructor(private readonly client: TypedSupabaseClient) {}

  async getOrCreateConversation(input: {
    chatId: string;
    userId: string | null;
    isGroup: boolean;
  }): Promise<string> {
    let query = this.client
      .from('conversations')
      .select('id')
      .eq('chat_id', input.chatId)
      .order('created_at', { ascending: false })
      .limit(1);

    if (input.userId) {
      query = query.eq('user_id', input.userId);
    } else {
      query = query.is('user_id', null);
    }

    const { data: existing, error: selectError } = await query.maybeSingle();
    if (selectError) {
      throw new Error(`Supabase conversations select failed: ${selectError.message}`);
    }
    if (existing) {
      return existing.id;
    }

    const { data: inserted, error: insertError } = await this.client
      .from('conversations')
      .insert({
        chat_id: input.chatId,
        user_id: input.userId,
        is_group: input.isGroup,
      })
      .select('id')
      .single();

    if (insertError) {
      throw new Error(`Supabase conversations insert failed: ${insertError.message}`);
    }
    return inserted.id;
  }

  async getRecentMessages(conversationId: string, limit: number): Promise<AIMessage[]> {
    if (limit <= 0) {
      return [];
    }

    const { data, error } = await this.client
      .from('messages')
      .select('role, content')
      .eq('conversation_id', conversationId)
      .order('created_at', { ascending: false })
      .limit(limit);

    if (error) {
      throw new Error(`Supabase messages select failed: ${error.message}`);
    }

    return (data ?? [])
      .reverse()
      .map((row) => ({ role: row.role, content: row.content }));
  }

  async appendMessage(input: {
    conversationId: string;
    userId: string | null;
    role: 'user' | 'assistant' | 'system';
    content: string;
    waMessageId?: string | null;
    metadata?: Record<string, unknown>;
  }): Promise<void> {
    const { error } = await this.client.from('messages').insert({
      conversation_id: input.conversationId,
      user_id: input.userId,
      role: input.role,
      content: input.content,
      wa_message_id: input.waMessageId ?? null,
      ...(input.metadata ? { metadata: input.metadata } : {}),
    });

    if (error) {
      throw new Error(`Supabase messages insert failed: ${error.message}`);
    }
  }

  async resetConversation(chatId: string, userId: string | null): Promise<void> {
    let query = this.client.from('conversations').delete().eq('chat_id', chatId);
    if (userId) {
      query = query.eq('user_id', userId);
    } else {
      query = query.is('user_id', null);
    }

    const { error } = await query;
    if (error) {
      throw new Error(`Supabase conversations delete failed: ${error.message}`);
    }
  }

  async clearAllUserData(userId: string): Promise<number> {
    const { data, error } = await this.client
      .from('conversations')
      .delete()
      .eq('user_id', userId)
      .select('id');

    if (error) {
      throw new Error(`Supabase conversations clearAllUserData failed: ${error.message}`);
    }
    return (data ?? []).length;
  }
}

class SupabaseWalletRepository implements WalletRepository {
  constructor(private readonly client: TypedSupabaseClient) {}

  async getWallet(userId: string, recentLimit = 5): Promise<WalletDetails> {
    let { data: wallet, error } = await this.client
      .from('token_wallets')
      .select('*')
      .eq('user_id', userId)
      .maybeSingle();

    if (error) {
      throw new Error(`Supabase token_wallets select failed: ${error.message}`);
    }

    if (!wallet) {
      const { data: created, error: insertError } = await this.client
        .from('token_wallets')
        .insert({ user_id: userId, balance: 0, lifetime_earned: 0, lifetime_spent: 0 })
        .select('*')
        .single();
      if (insertError) {
        throw new Error(`Supabase token_wallets insert failed: ${insertError.message}`);
      }
      wallet = created;
    }

    const { data: txs, error: txError } = await this.client
      .from('token_transactions')
      .select('*')
      .eq('wallet_id', wallet.id)
      .order('created_at', { ascending: false })
      .limit(recentLimit);

    if (txError) {
      throw new Error(`Supabase token_transactions select failed: ${txError.message}`);
    }

    return {
      walletId: wallet.id,
      userId: wallet.user_id,
      balance: Number(wallet.balance),
      lifetimeEarned: Number(wallet.lifetime_earned),
      lifetimeSpent: Number(wallet.lifetime_spent),
      lastDailyAt: wallet.last_daily_at,
      recentTransactions: (txs ?? []).map((tx) => ({
        id: tx.id,
        amount: Number(tx.amount),
        balanceAfter: Number(tx.balance_after),
        txType: tx.tx_type,
        reason: tx.reason,
        createdAt: tx.created_at,
      })),
    };
  }

  async claimDaily(userId: string, rewardAmount: number): Promise<DailyClaimResult> {
    const { data, error } = await this.client.rpc('claim_daily_reward', {
      p_user_id: userId,
      p_reward_amount: rewardAmount,
    });
    if (error) {
      throw new Error(`Supabase claim_daily_reward failed: ${error.message}`);
    }
    const row = data?.[0];
    if (!row) {
      throw new Error('Supabase claim_daily_reward returned no rows');
    }
    return {
      claimed: row.claimed,
      balance: Number(row.balance),
      nextClaimAt: row.next_claim_at,
      rewardAmount: Number(row.reward_amount),
    };
  }

  async transact(input: {
    userId: string;
    amount: number;
    txType: TokenTxType;
    reason: string;
    referenceId?: string;
    metadata?: Record<string, unknown>;
  }): Promise<{ balance: number; transactionId: string }> {
    const { data, error } = await this.client.rpc('apply_token_transaction', {
      p_user_id: input.userId,
      p_amount: input.amount,
      p_tx_type: input.txType,
      p_reason: input.reason,
      p_reference_id: input.referenceId ?? null,
      p_metadata: input.metadata ?? {},
    });
    if (error) {
      throw new Error(error.message);
    }
    const row = data?.[0];
    if (!row) {
      throw new Error('Supabase apply_token_transaction returned no rows');
    }
    return {
      balance: Number(row.balance),
      transactionId: row.transaction_id,
    };
  }

  async transfer(input: {
    fromUserId: string;
    toUserId: string;
    amount: number;
    reason?: string;
  }): Promise<TransferResult> {
    const { data, error } = await this.client.rpc('transfer_tokens', {
      p_from_user_id: input.fromUserId,
      p_to_user_id: input.toUserId,
      p_amount: input.amount,
      p_reason: input.reason ?? 'User transfer',
    });
    if (error) {
      throw new Error(error.message);
    }
    const row = data?.[0];
    if (!row) {
      throw new Error('Supabase transfer_tokens returned no rows');
    }
    return {
      fromBalance: Number(row.from_balance),
      toBalance: Number(row.to_balance),
    };
  }

  async getLeaderboard(limit = 10): Promise<LeaderboardEntry[]> {
    const { data: wallets, error } = await this.client
      .from('token_wallets')
      .select('user_id, balance')
      .order('balance', { ascending: false })
      .limit(limit);

    if (error) {
      throw new Error(`Supabase leaderboard query failed: ${error.message}`);
    }
    if (!wallets || wallets.length === 0) {
      return [];
    }

    const userIds = wallets.map((w) => w.user_id);
    const { data: users, error: usersError } = await this.client
      .from('bot_users')
      .select('id, display_name, phone_number')
      .in('id', userIds);

    if (usersError) {
      throw new Error(`Supabase leaderboard users lookup failed: ${usersError.message}`);
    }

    const userMap = new Map((users ?? []).map((u) => [u.id, u]));
    return wallets.map((w) => {
      const user = userMap.get(w.user_id);
      return {
        userId: w.user_id,
        displayName: user?.display_name ?? null,
        phoneNumber: user?.phone_number ?? null,
        balance: Number(w.balance),
      };
    });
  }
}

class SupabaseScheduledTaskRepository implements ScheduledTaskRepository {
  constructor(private readonly client: TypedSupabaseClient) {}

  private mapRow(row: Database['public']['Tables']['scheduled_tasks']['Row']): ScheduledTaskRecord {
    return {
      id: row.id,
      userId: row.user_id,
      chatId: row.chat_id,
      taskType: row.task_type,
      payload: row.payload,
      runAt: row.run_at,
      status: row.status,
      attempts: row.attempts,
      lastError: row.last_error,
      recurrenceRule: row.recurrence_rule,
      isPaused: row.is_paused,
      lastRunAt: row.last_run_at,
      createdAt: row.created_at,
    };
  }

  async createTask(input: {
    userId: string | null;
    chatId: string;
    taskType: string;
    payload: Record<string, unknown>;
    runAt: Date;
    recurrenceRule?: string | null;
  }): Promise<ScheduledTaskRecord> {
    const { data, error } = await this.client
      .from('scheduled_tasks')
      .insert({
        user_id: input.userId,
        chat_id: input.chatId,
        task_type: input.taskType,
        payload: input.payload,
        run_at: input.runAt.toISOString(),
        status: 'pending',
        recurrence_rule: input.recurrenceRule ?? null,
      })
      .select('*')
      .single();

    if (error) {
      throw new Error(`Supabase scheduled_tasks insert failed: ${error.message}`);
    }
    return this.mapRow(data);
  }

  async countActiveByUser(userId: string): Promise<number> {
    const { count, error } = await this.client
      .from('scheduled_tasks')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', userId)
      .in('status', ['pending', 'processing']);

    if (error) {
      throw new Error(`Supabase scheduled_tasks count failed: ${error.message}`);
    }
    return count ?? 0;
  }

  async listActiveByUser(userId: string): Promise<ScheduledTaskRecord[]> {
    const { data, error } = await this.client
      .from('scheduled_tasks')
      .select('*')
      .eq('user_id', userId)
      .in('status', ['pending', 'processing'])
      .order('run_at', { ascending: true });

    if (error) {
      throw new Error(`Supabase scheduled_tasks list failed: ${error.message}`);
    }
    return (data ?? []).map((row) => this.mapRow(row));
  }

  async listRecurringByUser(userId: string): Promise<ScheduledTaskRecord[]> {
    const { data, error } = await this.client
      .from('scheduled_tasks')
      .select('*')
      .eq('user_id', userId)
      .not('recurrence_rule', 'is', null)
      .not('status', 'in', '("cancelled","failed")')
      .order('run_at', { ascending: true });

    if (error) {
      throw new Error(`Supabase scheduled_tasks listRecurring failed: ${error.message}`);
    }
    return (data ?? []).map((row) => this.mapRow(row));
  }

  async setRecurringPaused(
    taskIdOrPrefix: string,
    userId: string,
    isPaused: boolean,
  ): Promise<boolean> {
    const list = await this.listRecurringByUser(userId);
    const needle = taskIdOrPrefix.trim().toLowerCase();
    const target = list.find(
      (t) => t.id.toLowerCase() === needle || t.id.toLowerCase().startsWith(needle),
    );
    if (!target) {
      return false;
    }

    const { error } = await this.client
      .from('scheduled_tasks')
      .update({ is_paused: isPaused })
      .eq('id', target.id)
      .eq('user_id', userId);

    if (error) {
      throw new Error(`Supabase scheduled_tasks setRecurringPaused failed: ${error.message}`);
    }
    return true;
  }

  async rescheduleRecurringTask(taskId: string, nextRunAt: Date, lastRunAt: Date): Promise<void> {
    const { error } = await this.client
      .from('scheduled_tasks')
      .update({
        status: 'pending',
        attempts: 0,
        last_error: null,
        run_at: nextRunAt.toISOString(),
        last_run_at: lastRunAt.toISOString(),
      })
      .eq('id', taskId);

    if (error) {
      throw new Error(`Supabase scheduled_tasks reschedule failed: ${error.message}`);
    }
  }

  async cancelByUser(taskIdOrPrefix: string, userId: string): Promise<boolean> {
    const active = await this.listActiveByUser(userId);
    const needle = taskIdOrPrefix.trim().toLowerCase();
    const target = active.find(
      (t) =>
        t.status === 'pending' &&
        (t.id.toLowerCase() === needle || t.id.toLowerCase().startsWith(needle)),
    );
    if (!target) {
      return false;
    }

    const { error } = await this.client
      .from('scheduled_tasks')
      .update({ status: 'cancelled' })
      .eq('id', target.id)
      .eq('user_id', userId)
      .eq('status', 'pending');

    if (error) {
      throw new Error(`Supabase scheduled_tasks cancel failed: ${error.message}`);
    }
    return true;
  }

  async claimDueTasks(limit = 10): Promise<ScheduledTaskRecord[]> {
    const { data, error } = await this.client.rpc('claim_due_scheduled_tasks', {
      p_limit: limit,
    });
    if (error) {
      throw new Error(`Supabase claim_due_scheduled_tasks failed: ${error.message}`);
    }
    return (data ?? []).map((row) => this.mapRow(row));
  }

  async markSent(taskId: string): Promise<void> {
    const { error } = await this.client
      .from('scheduled_tasks')
      .update({ status: 'sent', last_error: null })
      .eq('id', taskId);
    if (error) {
      throw new Error(`Supabase scheduled_tasks markSent failed: ${error.message}`);
    }
  }

  async markFailed(taskId: string, errorMessage: string): Promise<void> {
    const { error } = await this.client
      .from('scheduled_tasks')
      .update({ status: 'failed', last_error: errorMessage })
      .eq('id', taskId);
    if (error) {
      throw new Error(`Supabase scheduled_tasks markFailed failed: ${error.message}`);
    }
  }

  async getStatusCounts(): Promise<Record<string, number>> {
    const { data, error } = await this.client
      .from('scheduled_tasks')
      .select('status')
      .limit(2000);

    if (error) {
      throw new Error(`Supabase scheduled_tasks status counts failed: ${error.message}`);
    }

    const counts: Record<string, number> = {
      pending: 0,
      processing: 0,
      sent: 0,
      failed: 0,
      cancelled: 0,
    };
    for (const row of data ?? []) {
      counts[row.status] = (counts[row.status] ?? 0) + 1;
    }
    return counts;
  }

  async recoverStaleProcessingTasks(
    staleBeforeIso: string,
    maxAttempts = 3,
  ): Promise<{ recoveredPending: number; markedFailed: number }> {
    const { data, error } = await this.client.rpc('recover_stale_scheduled_tasks', {
      p_stale_before: staleBeforeIso,
      p_max_attempts: maxAttempts,
    });
    if (error) {
      throw new Error(`Supabase recover_stale_scheduled_tasks failed: ${error.message}`);
    }
    const row = data?.[0];
    return {
      recoveredPending: Number(row?.recovered_pending ?? 0),
      markedFailed: Number(row?.marked_failed ?? 0),
    };
  }
}

class SupabaseUptimeMonitorRepository implements UptimeMonitorRepository {
  constructor(private readonly client: TypedSupabaseClient) {}

  private mapRow(row: Database['public']['Tables']['uptime_monitors']['Row']): UptimeMonitorRecord {
    return {
      id: row.id,
      userId: row.user_id,
      chatId: row.chat_id,
      target: row.target,
      intervalMinutes: row.interval_minutes,
      isActive: row.is_active,
      lastStatus: row.last_status,
      lastStatusCode: row.last_status_code,
      lastLatencyMs: row.last_latency_ms,
      avgLatencyMs: row.avg_latency_ms,
      minLatencyMs: row.min_latency_ms,
      maxLatencyMs: row.max_latency_ms,
      totalChecks: row.total_checks,
      totalUp: row.total_up,
      lastError: row.last_error,
      nextCheckAt: row.next_check_at,
      lastCheckedAt: row.last_checked_at,
      createdAt: row.created_at,
    };
  }

  async createMonitor(input: {
    userId: string;
    chatId: string;
    target: string;
    intervalMinutes: number;
  }): Promise<UptimeMonitorRecord> {
    const { data, error } = await this.client
      .from('uptime_monitors')
      .insert({
        user_id: input.userId,
        chat_id: input.chatId,
        target: input.target,
        interval_minutes: input.intervalMinutes,
      })
      .select('*')
      .single();

    if (error) {
      throw new Error(`Supabase uptime_monitors insert failed: ${error.message}`);
    }
    return this.mapRow(data);
  }

  async countActiveByUser(userId: string): Promise<number> {
    const { count, error } = await this.client
      .from('uptime_monitors')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', userId)
      .eq('is_active', true);

    if (error) {
      throw new Error(`Supabase uptime_monitors count failed: ${error.message}`);
    }
    return count ?? 0;
  }

  async listByUser(userId: string): Promise<UptimeMonitorRecord[]> {
    const { data, error } = await this.client
      .from('uptime_monitors')
      .select('*')
      .eq('user_id', userId)
      .order('created_at', { ascending: true });

    if (error) {
      throw new Error(`Supabase uptime_monitors list failed: ${error.message}`);
    }
    return (data ?? []).map((row) => this.mapRow(row));
  }

  async findByIdOrPrefix(idOrPrefix: string): Promise<UptimeMonitorRecord | null> {
    const needle = idOrPrefix.trim().toLowerCase();
    const { data, error } = await this.client
      .from('uptime_monitors')
      .select('*')
      .order('created_at', { ascending: true })
      .limit(200);

    if (error) {
      throw new Error(`Supabase uptime_monitors lookup failed: ${error.message}`);
    }
    const matched = (data ?? []).find(
      (row) => row.id.toLowerCase() === needle || row.id.toLowerCase().startsWith(needle),
    );
    return matched ? this.mapRow(matched) : null;
  }

  async setActive(id: string, isActive: boolean): Promise<boolean> {
    const { data, error } = await this.client
      .from('uptime_monitors')
      .update({
        is_active: isActive,
        ...(isActive ? { next_check_at: new Date().toISOString() } : {}),
      })
      .eq('id', id)
      .select('id')
      .maybeSingle();

    if (error) {
      throw new Error(`Supabase uptime_monitors update failed: ${error.message}`);
    }
    return Boolean(data);
  }

  async remove(id: string): Promise<boolean> {
    const { data, error } = await this.client
      .from('uptime_monitors')
      .delete()
      .eq('id', id)
      .select('id')
      .maybeSingle();

    if (error) {
      throw new Error(`Supabase uptime_monitors delete failed: ${error.message}`);
    }
    return Boolean(data);
  }

  async claimDueMonitors(limit = 10): Promise<UptimeMonitorRecord[]> {
    const { data, error } = await this.client.rpc('claim_due_uptime_monitors', {
      p_limit: limit,
    });
    if (error) {
      throw new Error(`Supabase claim_due_uptime_monitors failed: ${error.message}`);
    }
    return (data ?? []).map((row) => this.mapRow(row));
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
    const { error } = await this.client
      .from('uptime_monitors')
      .update({
        last_status: result.status,
        last_status_code: result.statusCode,
        last_latency_ms: result.latencyMs,
        avg_latency_ms: result.avgLatencyMs,
        min_latency_ms: result.minLatencyMs,
        max_latency_ms: result.maxLatencyMs,
        total_checks: result.totalChecks,
        total_up: result.totalUp,
        last_error: result.lastError,
        last_checked_at: result.checkedAt.toISOString(),
      })
      .eq('id', id);

    if (error) {
      throw new Error(`Supabase uptime_monitors recordCheckResult failed: ${error.message}`);
    }
  }

  async getSummaryCounts(): Promise<{ total: number; active: number; down: number }> {
    const { data, error } = await this.client
      .from('uptime_monitors')
      .select('is_active, last_status')
      .limit(500);

    if (error) {
      throw new Error(`Supabase uptime_monitors summary counts failed: ${error.message}`);
    }

    let total = 0;
    let active = 0;
    let down = 0;
    for (const row of data ?? []) {
      total += 1;
      if (row.is_active) active += 1;
      if (row.is_active && row.last_status === 'down') down += 1;
    }
    return { total, active, down };
  }
}

class SupabasePollRepository implements PollRepository {
  constructor(private readonly client: TypedSupabaseClient) {}

  private mapRow(row: Database['public']['Tables']['bot_polls']['Row']): PollRecord {
    return {
      id: row.id,
      shortId: row.short_id,
      chatId: row.chat_id,
      messageId: row.message_id,
      creatorJid: row.creator_jid,
      question: row.question,
      options: Array.isArray(row.options) ? row.options : [],
      selectableCount: row.selectable_count,
      pollEncKeyB64: row.poll_enc_key_b64,
      rawMessageJson: row.raw_message_json,
      votesJson: row.votes_json ?? {},
      isClosed: row.is_closed,
      createdBy: row.created_by,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  async createPoll(input: CreatePollInput): Promise<PollRecord> {
    const { data, error } = await this.client
      .from('bot_polls')
      .insert({
        short_id: input.shortId,
        chat_id: input.chatId,
        message_id: input.messageId,
        creator_jid: input.creatorJid,
        question: input.question,
        options: input.options,
        selectable_count: input.selectableCount,
        poll_enc_key_b64: input.pollEncKeyB64 ?? null,
        raw_message_json: input.rawMessageJson ?? null,
        created_by: input.createdBy ?? null,
      })
      .select()
      .single();

    if (error || !data) {
      throw new Error(`Supabase bot_polls insert failed: ${error?.message ?? 'no row'}`);
    }
    return this.mapRow(data);
  }

  async findByShortId(shortId: string): Promise<PollRecord | null> {
    const { data, error } = await this.client
      .from('bot_polls')
      .select('*')
      .eq('short_id', shortId.trim())
      .maybeSingle();

    if (error) {
      throw new Error(`Supabase bot_polls findByShortId failed: ${error.message}`);
    }
    return data ? this.mapRow(data) : null;
  }

  async findByMessageId(messageId: string): Promise<PollRecord | null> {
    const { data, error } = await this.client
      .from('bot_polls')
      .select('*')
      .eq('message_id', messageId)
      .maybeSingle();

    if (error) {
      throw new Error(`Supabase bot_polls findByMessageId failed: ${error.message}`);
    }
    return data ? this.mapRow(data) : null;
  }

  async listByChat(chatId: string, limit = 5): Promise<PollRecord[]> {
    const { data, error } = await this.client
      .from('bot_polls')
      .select('*')
      .eq('chat_id', chatId)
      .order('created_at', { ascending: false })
      .limit(limit);

    if (error) {
      throw new Error(`Supabase bot_polls listByChat failed: ${error.message}`);
    }
    return (data ?? []).map((row) => this.mapRow(row));
  }

  async updateVotes(messageId: string, votes: PollVotesMap): Promise<void> {
    const { error } = await this.client
      .from('bot_polls')
      .update({ votes_json: votes })
      .eq('message_id', messageId);

    if (error) {
      throw new Error(`Supabase bot_polls updateVotes failed: ${error.message}`);
    }
  }

  async closePoll(shortId: string): Promise<boolean> {
    const { data, error } = await this.client
      .from('bot_polls')
      .update({ is_closed: true })
      .eq('short_id', shortId.trim())
      .select('id')
      .maybeSingle();

    if (error) {
      throw new Error(`Supabase bot_polls closePoll failed: ${error.message}`);
    }
    return Boolean(data);
  }
}

class SupabaseGroupSettingsRepository implements GroupSettingsRepository {
  constructor(private readonly client: TypedSupabaseClient) {}

  private mapRow(row: Database['public']['Tables']['group_settings']['Row']): GroupSettingsRecord {
    return {
      chatId: row.chat_id,
      welcomeEnabled: row.welcome_enabled,
      welcomeMessage: row.welcome_message,
      leaveEnabled: row.leave_enabled,
      eventsEnabled: row.events_enabled,
      interactiveEnabled: row.interactive_enabled,
      updatedBy: row.updated_by,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  async getByChatId(chatId: string): Promise<GroupSettingsRecord | null> {
    const { data, error } = await this.client
      .from('group_settings')
      .select('*')
      .eq('chat_id', chatId)
      .maybeSingle();

    if (error) {
      throw new Error(`Supabase group_settings getByChatId failed: ${error.message}`);
    }
    return data ? this.mapRow(data) : null;
  }

  async upsertSettings(
    chatId: string,
    input: UpdateGroupSettingsInput,
  ): Promise<GroupSettingsRecord> {
    const existing = await this.getByChatId(chatId);
    const payload: Database['public']['Tables']['group_settings']['Insert'] = {
      chat_id: chatId,
      welcome_enabled: input.welcomeEnabled ?? existing?.welcomeEnabled ?? false,
      welcome_message:
        input.welcomeMessage !== undefined
          ? input.welcomeMessage
          : (existing?.welcomeMessage ?? null),
      leave_enabled: input.leaveEnabled ?? existing?.leaveEnabled ?? false,
      events_enabled: input.eventsEnabled ?? existing?.eventsEnabled ?? false,
      interactive_enabled: input.interactiveEnabled ?? existing?.interactiveEnabled ?? true,
      updated_by: input.updatedBy !== undefined ? input.updatedBy : (existing?.updatedBy ?? null),
    };

    const { data, error } = await this.client
      .from('group_settings')
      .upsert(payload, { onConflict: 'chat_id' })
      .select()
      .single();

    if (error || !data) {
      throw new Error(`Supabase group_settings upsert failed: ${error?.message ?? 'no row'}`);
    }
    return this.mapRow(data);
  }
}

export function createSupabaseRepositories(
  wrapper: SupabaseClientWrapper,
  logger: AppLogger,
): RepositoryBundle {
  const repoLogger = logger.child({ module: 'supabase-repositories' });
  return {
    config: new SupabaseConfigRepository(wrapper.client),
    users: new SupabaseUserRepository(wrapper.client),
    plugins: new SupabasePluginStateRepository(wrapper.client),
    usageLogs: new SupabaseUsageLogRepository(wrapper.client, repoLogger),
    userPreferences: new SupabaseUserPreferenceRepository(wrapper.client),
    conversations: new SupabaseConversationRepository(wrapper.client),
    wallets: new SupabaseWalletRepository(wrapper.client),
    scheduledTasks: new SupabaseScheduledTaskRepository(wrapper.client),
    stickerPacks: new SupabaseStickerPackRepository(wrapper.client),
    uptimeMonitors: new SupabaseUptimeMonitorRepository(wrapper.client),
    polls: new SupabasePollRepository(wrapper.client),
    groupSettings: new SupabaseGroupSettingsRepository(wrapper.client),
    todos: new SupabaseTodoRepository(wrapper.client),
    notes: new SupabaseNoteRepository(wrapper.client),
    countdowns: new SupabaseCountdownRepository(wrapper.client),
    pomodoros: new SupabasePomodoroRepository(wrapper.client),
    dailyBriefings: new SupabaseDailyBriefingRepository(wrapper.client),
    bookmarks: new SupabaseBookmarkRepository(wrapper.client),
    habits: new SupabaseHabitRepository(wrapper.client),
    expenses: new SupabaseExpenseRepository(wrapper.client),
    journals: new SupabaseJournalRepository(wrapper.client),
    clipboards: new SupabaseClipboardRepository(wrapper.client),
    fileVault: new SupabaseFileVaultRepository(wrapper.client),
    calendarEvents: new SupabaseCalendarEventRepository(wrapper.client),
    voiceNotes: new SupabaseVoiceNoteRepository(wrapper.client),
    knowledgeBase: new SupabaseKnowledgeBaseRepository(wrapper.client),
    autoReplyRules: new SupabaseAutoReplyRuleRepository(wrapper.client),
    keywordTriggers: new SupabaseKeywordTriggerRepository(wrapper.client),
    afkStatus: new SupabaseAfkStatusRepository(wrapper.client),
    rssSubscriptions: new SupabaseRssSubscriptionRepository(wrapper.client),
    webChangeMonitors: new SupabaseWebChangeMonitorRepository(wrapper.client),
    priceMonitors: new SupabasePriceMonitorRepository(wrapper.client),
    workflows: new SupabaseWorkflowRepository(wrapper.client),
    agentRuns: new SupabaseAgentRunRepository(wrapper.client),
    aiMemories: new SupabaseAIMemoryRepository(wrapper.client),
    aiPersonas: new SupabaseAIPersonaRepository(wrapper.client),
    progression: new SupabaseProgressionRepository(wrapper.client),
    inventory: new SupabaseInventoryRepository(wrapper.client),
    achievements: new SupabaseAchievementRepository(wrapper.client),
    rpg: new SupabaseRpgRepository(wrapper.client),
    health: wrapper,
  };
}
