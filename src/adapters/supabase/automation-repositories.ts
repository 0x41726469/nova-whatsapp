import type { SupabaseClient } from '@supabase/supabase-js';
import type {
  AfkStatusRepository,
  AutoReplyRuleRecord,
  AutoReplyRuleRepository,
  KeywordTriggerRecord,
  KeywordTriggerRepository,
  RuleMatchMode,
  TriggerActionType,
  TriggerMatchMode,
  UserAfkRecord,
} from '../../core/repositories.js';
import type { Database } from './database.types.js';

type TypedSupabaseClient = SupabaseClient<Database>;

export class SupabaseAutoReplyRuleRepository implements AutoReplyRuleRepository {
  constructor(private readonly client: TypedSupabaseClient) {}

  private mapRow(row: Database['public']['Tables']['auto_reply_rules']['Row']): AutoReplyRuleRecord {
    return {
      id: row.id,
      shortId: row.short_id,
      scopeChatId: row.scope_chat_id,
      ownerUserId: row.owner_user_id,
      name: row.name,
      matchMode: row.match_mode,
      triggerText: row.trigger_text,
      responseText: row.response_text,
      cooldownSec: row.cooldown_sec,
      activeHoursWib: row.active_hours_wib,
      isEnabled: row.is_enabled,
      lastTriggeredAt: row.last_triggered_at,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  async createRule(input: {
    shortId: string;
    scopeChatId: string;
    ownerUserId: string;
    name: string;
    matchMode: RuleMatchMode;
    triggerText?: string | null;
    responseText: string;
    cooldownSec?: number;
    activeHoursWib?: string | null;
  }): Promise<AutoReplyRuleRecord> {
    const { data, error } = await this.client
      .from('auto_reply_rules')
      .insert({
        short_id: input.shortId,
        scope_chat_id: input.scopeChatId,
        owner_user_id: input.ownerUserId,
        name: input.name,
        match_mode: input.matchMode,
        trigger_text: input.triggerText ?? null,
        response_text: input.responseText,
        cooldown_sec: input.cooldownSec ?? 60,
        active_hours_wib: input.activeHoursWib ?? null,
      })
      .select()
      .single();

    if (error || !data) {
      throw new Error(`Supabase auto_reply_rules insert failed: ${error?.message ?? 'no row'}`);
    }
    return this.mapRow(data);
  }

  async listByScope(scopeChatId: string): Promise<AutoReplyRuleRecord[]> {
    const { data, error } = await this.client
      .from('auto_reply_rules')
      .select('*')
      .eq('scope_chat_id', scopeChatId)
      .order('created_at', { ascending: true });

    if (error) {
      throw new Error(`Supabase auto_reply_rules list failed: ${error.message}`);
    }
    return (data ?? []).map((r) => this.mapRow(r));
  }

  async listActiveForChat(chatId: string): Promise<AutoReplyRuleRecord[]> {
    const { data, error } = await this.client
      .from('auto_reply_rules')
      .select('*')
      .eq('is_enabled', true)
      .in('scope_chat_id', [chatId, '__global__'])
      .order('created_at', { ascending: true });

    if (error) {
      throw new Error(`Supabase auto_reply_rules listActive failed: ${error.message}`);
    }
    return (data ?? []).map((r) => this.mapRow(r));
  }

  async setEnabled(scopeChatId: string, shortId: string, isEnabled: boolean): Promise<boolean> {
    const { data, error } = await this.client
      .from('auto_reply_rules')
      .update({ is_enabled: isEnabled })
      .eq('scope_chat_id', scopeChatId)
      .eq('short_id', shortId.trim())
      .select('id')
      .maybeSingle();

    if (error) {
      throw new Error(`Supabase auto_reply_rules setEnabled failed: ${error.message}`);
    }
    return Boolean(data);
  }

  async deleteRule(scopeChatId: string, shortId: string): Promise<boolean> {
    const { data, error } = await this.client
      .from('auto_reply_rules')
      .delete()
      .eq('scope_chat_id', scopeChatId)
      .eq('short_id', shortId.trim())
      .select('id')
      .maybeSingle();

    if (error) {
      throw new Error(`Supabase auto_reply_rules delete failed: ${error.message}`);
    }
    return Boolean(data);
  }

  async touchTriggered(id: string, atIso: string): Promise<void> {
    await this.client
      .from('auto_reply_rules')
      .update({ last_triggered_at: atIso })
      .eq('id', id);
  }
}

export class SupabaseKeywordTriggerRepository implements KeywordTriggerRepository {
  constructor(private readonly client: TypedSupabaseClient) {}

  private mapRow(row: Database['public']['Tables']['keyword_triggers']['Row']): KeywordTriggerRecord {
    return {
      id: row.id,
      shortId: row.short_id,
      chatId: row.chat_id,
      createdBy: row.created_by,
      keyword: row.keyword,
      matchMode: row.match_mode,
      actionType: row.action_type,
      actionValue: row.action_value,
      cooldownSec: row.cooldown_sec,
      isEnabled: row.is_enabled,
      triggerCount: row.trigger_count,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  async createTrigger(input: {
    shortId: string;
    chatId: string;
    createdBy: string;
    keyword: string;
    matchMode: TriggerMatchMode;
    actionType: TriggerActionType;
    actionValue: string;
    cooldownSec?: number;
  }): Promise<KeywordTriggerRecord> {
    const { data, error } = await this.client
      .from('keyword_triggers')
      .insert({
        short_id: input.shortId,
        chat_id: input.chatId,
        created_by: input.createdBy,
        keyword: input.keyword,
        match_mode: input.matchMode,
        action_type: input.actionType,
        action_value: input.actionValue,
        cooldown_sec: input.cooldownSec ?? 30,
      })
      .select()
      .single();

    if (error || !data) {
      throw new Error(`Supabase keyword_triggers insert failed: ${error?.message ?? 'no row'}`);
    }
    return this.mapRow(data);
  }

  async listByChat(chatId: string): Promise<KeywordTriggerRecord[]> {
    const { data, error } = await this.client
      .from('keyword_triggers')
      .select('*')
      .eq('chat_id', chatId)
      .order('created_at', { ascending: true });

    if (error) {
      throw new Error(`Supabase keyword_triggers list failed: ${error.message}`);
    }
    return (data ?? []).map((r) => this.mapRow(r));
  }

  async listActiveByChat(chatId: string): Promise<KeywordTriggerRecord[]> {
    const { data, error } = await this.client
      .from('keyword_triggers')
      .select('*')
      .eq('chat_id', chatId)
      .eq('is_enabled', true)
      .order('created_at', { ascending: true });

    if (error) {
      throw new Error(`Supabase keyword_triggers listActive failed: ${error.message}`);
    }
    return (data ?? []).map((r) => this.mapRow(r));
  }

  async setEnabled(chatId: string, shortId: string, isEnabled: boolean): Promise<boolean> {
    const { data, error } = await this.client
      .from('keyword_triggers')
      .update({ is_enabled: isEnabled })
      .eq('chat_id', chatId)
      .eq('short_id', shortId.trim())
      .select('id')
      .maybeSingle();

    if (error) {
      throw new Error(`Supabase keyword_triggers setEnabled failed: ${error.message}`);
    }
    return Boolean(data);
  }

  async deleteTrigger(chatId: string, shortId: string): Promise<boolean> {
    const { data, error } = await this.client
      .from('keyword_triggers')
      .delete()
      .eq('chat_id', chatId)
      .eq('short_id', shortId.trim())
      .select('id')
      .maybeSingle();

    if (error) {
      throw new Error(`Supabase keyword_triggers delete failed: ${error.message}`);
    }
    return Boolean(data);
  }

  async incrementTriggerCount(id: string): Promise<void> {
    const { data } = await this.client
      .from('keyword_triggers')
      .select('trigger_count')
      .eq('id', id)
      .maybeSingle();
    if (data) {
      await this.client
        .from('keyword_triggers')
        .update({ trigger_count: (data.trigger_count ?? 0) + 1 })
        .eq('id', id);
    }
  }
}

export class SupabaseAfkStatusRepository implements AfkStatusRepository {
  constructor(private readonly client: TypedSupabaseClient) {}

  async getByUser(userId: string): Promise<UserAfkRecord | null> {
    const { data, error } = await this.client
      .from('user_afk_status')
      .select('*')
      .eq('user_id', userId)
      .maybeSingle();

    if (error) {
      throw new Error(`Supabase user_afk_status get failed: ${error.message}`);
    }
    if (!data) return null;
    return {
      userId: data.user_id,
      isAfk: data.is_afk,
      reason: data.reason,
      sinceAt: data.since_at,
    };
  }

  async setAfk(
    userId: string,
    isAfk: boolean,
    reason?: string | null,
  ): Promise<UserAfkRecord> {
    const sinceAt = isAfk ? new Date().toISOString() : null;
    const { data, error } = await this.client
      .from('user_afk_status')
      .upsert(
        {
          user_id: userId,
          is_afk: isAfk,
          reason: isAfk ? (reason ?? null) : null,
          since_at: sinceAt,
        },
        { onConflict: 'user_id' },
      )
      .select()
      .single();

    if (error || !data) {
      throw new Error(`Supabase user_afk_status upsert failed: ${error?.message ?? 'no row'}`);
    }
    return {
      userId: data.user_id,
      isAfk: data.is_afk,
      reason: data.reason,
      sinceAt: data.since_at,
    };
  }
}
