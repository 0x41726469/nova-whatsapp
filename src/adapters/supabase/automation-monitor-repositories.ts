import type {
  PriceMonitorRecord,
  PriceMonitorRepository,
  RssSubscriptionRecord,
  RssSubscriptionRepository,
  WebChangeMonitorRecord,
  WebChangeMonitorRepository,
} from '../../core/repositories.js';
import type { TypedSupabaseClient } from './client.js';
import type { Database } from './database.types.js';

function isDue(
  isEnabled: boolean,
  lastCheckedAt: string | null,
  intervalMinutes: number,
  failCount: number,
  nowMs: number,
): boolean {
  if (!isEnabled) return false;
  if (!lastCheckedAt) return true;
  const backoff = failCount >= 3 ? Math.min(4, failCount - 1) : 1;
  return nowMs >= new Date(lastCheckedAt).getTime() + intervalMinutes * 60_000 * backoff;
}

export class SupabaseRssSubscriptionRepository implements RssSubscriptionRepository {
  constructor(private readonly client: TypedSupabaseClient) {}

  private mapRow(row: Database['public']['Tables']['rss_subscriptions']['Row']): RssSubscriptionRecord {
    const seen = Array.isArray(row.seen_guids)
      ? row.seen_guids.filter((v): v is string => typeof v === 'string')
      : [];
    return {
      id: row.id,
      shortId: row.short_id,
      userId: row.user_id,
      chatId: row.chat_id,
      title: row.title,
      feedUrl: row.feed_url,
      intervalMinutes: row.interval_minutes,
      seenGuids: seen,
      failCount: row.fail_count,
      lastError: row.last_error,
      lastCheckedAt: row.last_checked_at,
      isEnabled: row.is_enabled,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  async createSubscription(input: {
    shortId: string;
    userId: string;
    chatId: string;
    title: string;
    feedUrl: string;
    intervalMinutes: number;
    seenGuids?: string[];
  }): Promise<RssSubscriptionRecord> {
    const now = new Date().toISOString();
    const { data, error } = await this.client
      .from('rss_subscriptions')
      .insert({
        short_id: input.shortId,
        user_id: input.userId,
        chat_id: input.chatId,
        title: input.title,
        feed_url: input.feedUrl,
        interval_minutes: input.intervalMinutes,
        seen_guids: (input.seenGuids ?? []).slice(0, 50),
        last_checked_at: now,
        is_enabled: true,
      })
      .select()
      .single();

    if (error || !data) {
      throw new Error(`Supabase rss_subscriptions insert failed: ${error?.message ?? 'no row'}`);
    }
    return this.mapRow(data);
  }

  async listByUser(userId: string): Promise<RssSubscriptionRecord[]> {
    const { data, error } = await this.client
      .from('rss_subscriptions')
      .select('*')
      .eq('user_id', userId)
      .order('created_at', { ascending: true });

    if (error) {
      throw new Error(`Supabase rss_subscriptions list failed: ${error.message}`);
    }
    return (data ?? []).map((r) => this.mapRow(r));
  }

  async getByUser(userId: string, shortId: string): Promise<RssSubscriptionRecord | null> {
    const { data, error } = await this.client
      .from('rss_subscriptions')
      .select('*')
      .eq('user_id', userId)
      .ilike('short_id', shortId.trim())
      .maybeSingle();

    if (error) {
      throw new Error(`Supabase rss_subscriptions get failed: ${error.message}`);
    }
    return data ? this.mapRow(data) : null;
  }

  async listDue(nowIso: string, limit = 10): Promise<RssSubscriptionRecord[]> {
    const { data, error } = await this.client
      .from('rss_subscriptions')
      .select('*')
      .eq('is_enabled', true)
      .order('last_checked_at', { ascending: true, nullsFirst: true })
      .limit(limit * 3);

    if (error) {
      throw new Error(`Supabase rss_subscriptions listDue failed: ${error.message}`);
    }
    const nowMs = new Date(nowIso).getTime();
    return (data ?? [])
      .map((r) => this.mapRow(r))
      .filter((r) => isDue(r.isEnabled, r.lastCheckedAt, r.intervalMinutes, r.failCount, nowMs))
      .slice(0, limit);
  }

  async setEnabled(userId: string, shortId: string, isEnabled: boolean): Promise<boolean> {
    const { data, error } = await this.client
      .from('rss_subscriptions')
      .update({ is_enabled: isEnabled, ...(isEnabled ? { fail_count: 0 } : {}) })
      .eq('user_id', userId)
      .ilike('short_id', shortId.trim())
      .select('id');

    if (error) {
      throw new Error(`Supabase rss_subscriptions setEnabled failed: ${error.message}`);
    }
    return (data?.length ?? 0) > 0;
  }

  async deleteByUser(userId: string, shortId: string): Promise<boolean> {
    const { data, error } = await this.client
      .from('rss_subscriptions')
      .delete()
      .eq('user_id', userId)
      .ilike('short_id', shortId.trim())
      .select('id');

    if (error) {
      throw new Error(`Supabase rss_subscriptions delete failed: ${error.message}`);
    }
    return (data?.length ?? 0) > 0;
  }

  async recordCheckSuccess(
    id: string,
    seenGuids: string[],
    checkedAtIso: string,
    title?: string,
  ): Promise<void> {
    const { error } = await this.client
      .from('rss_subscriptions')
      .update({
        seen_guids: seenGuids.slice(0, 50),
        fail_count: 0,
        last_error: null,
        last_checked_at: checkedAtIso,
        ...(title ? { title } : {}),
      })
      .eq('id', id);

    if (error) {
      throw new Error(`Supabase rss_subscriptions recordCheckSuccess failed: ${error.message}`);
    }
  }

  async recordCheckFailure(id: string, errorMsg: string, checkedAtIso: string): Promise<void> {
    const { data } = await this.client
      .from('rss_subscriptions')
      .select('fail_count')
      .eq('id', id)
      .maybeSingle();
    const nextFail = (data?.fail_count ?? 0) + 1;
    await this.client
      .from('rss_subscriptions')
      .update({
        fail_count: nextFail,
        last_error: errorMsg.slice(0, 300),
        last_checked_at: checkedAtIso,
      })
      .eq('id', id);
  }
}

export class SupabaseWebChangeMonitorRepository implements WebChangeMonitorRepository {
  constructor(private readonly client: TypedSupabaseClient) {}

  private mapRow(
    row: Database['public']['Tables']['web_change_monitors']['Row'],
  ): WebChangeMonitorRecord {
    return {
      id: row.id,
      shortId: row.short_id,
      userId: row.user_id,
      chatId: row.chat_id,
      label: row.label,
      url: row.url,
      intervalMinutes: row.interval_minutes,
      lastHash: row.last_hash,
      lastSnippet: row.last_snippet,
      failCount: row.fail_count,
      lastError: row.last_error,
      lastCheckedAt: row.last_checked_at,
      isEnabled: row.is_enabled,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  async createMonitor(input: {
    shortId: string;
    userId: string;
    chatId: string;
    label: string;
    url: string;
    intervalMinutes: number;
    lastHash: string | null;
    lastSnippet: string | null;
  }): Promise<WebChangeMonitorRecord> {
    const now = new Date().toISOString();
    const { data, error } = await this.client
      .from('web_change_monitors')
      .insert({
        short_id: input.shortId,
        user_id: input.userId,
        chat_id: input.chatId,
        label: input.label,
        url: input.url,
        interval_minutes: input.intervalMinutes,
        last_hash: input.lastHash,
        last_snippet: input.lastSnippet,
        last_checked_at: now,
        is_enabled: true,
      })
      .select()
      .single();

    if (error || !data) {
      throw new Error(`Supabase web_change_monitors insert failed: ${error?.message ?? 'no row'}`);
    }
    return this.mapRow(data);
  }

  async listByUser(userId: string): Promise<WebChangeMonitorRecord[]> {
    const { data, error } = await this.client
      .from('web_change_monitors')
      .select('*')
      .eq('user_id', userId)
      .order('created_at', { ascending: true });

    if (error) {
      throw new Error(`Supabase web_change_monitors list failed: ${error.message}`);
    }
    return (data ?? []).map((r) => this.mapRow(r));
  }

  async getByUser(userId: string, shortId: string): Promise<WebChangeMonitorRecord | null> {
    const { data, error } = await this.client
      .from('web_change_monitors')
      .select('*')
      .eq('user_id', userId)
      .ilike('short_id', shortId.trim())
      .maybeSingle();

    if (error) {
      throw new Error(`Supabase web_change_monitors get failed: ${error.message}`);
    }
    return data ? this.mapRow(data) : null;
  }

  async listDue(nowIso: string, limit = 10): Promise<WebChangeMonitorRecord[]> {
    const { data, error } = await this.client
      .from('web_change_monitors')
      .select('*')
      .eq('is_enabled', true)
      .order('last_checked_at', { ascending: true, nullsFirst: true })
      .limit(limit * 3);

    if (error) {
      throw new Error(`Supabase web_change_monitors listDue failed: ${error.message}`);
    }
    const nowMs = new Date(nowIso).getTime();
    return (data ?? [])
      .map((r) => this.mapRow(r))
      .filter((r) => isDue(r.isEnabled, r.lastCheckedAt, r.intervalMinutes, r.failCount, nowMs))
      .slice(0, limit);
  }

  async setEnabled(userId: string, shortId: string, isEnabled: boolean): Promise<boolean> {
    const { data, error } = await this.client
      .from('web_change_monitors')
      .update({ is_enabled: isEnabled, ...(isEnabled ? { fail_count: 0 } : {}) })
      .eq('user_id', userId)
      .ilike('short_id', shortId.trim())
      .select('id');

    if (error) {
      throw new Error(`Supabase web_change_monitors setEnabled failed: ${error.message}`);
    }
    return (data?.length ?? 0) > 0;
  }

  async deleteByUser(userId: string, shortId: string): Promise<boolean> {
    const { data, error } = await this.client
      .from('web_change_monitors')
      .delete()
      .eq('user_id', userId)
      .ilike('short_id', shortId.trim())
      .select('id');

    if (error) {
      throw new Error(`Supabase web_change_monitors delete failed: ${error.message}`);
    }
    return (data?.length ?? 0) > 0;
  }

  async recordCheckSuccess(
    id: string,
    lastHash: string,
    lastSnippet: string,
    checkedAtIso: string,
  ): Promise<void> {
    const { error } = await this.client
      .from('web_change_monitors')
      .update({
        last_hash: lastHash,
        last_snippet: lastSnippet,
        fail_count: 0,
        last_error: null,
        last_checked_at: checkedAtIso,
      })
      .eq('id', id);

    if (error) {
      throw new Error(`Supabase web_change_monitors recordCheckSuccess failed: ${error.message}`);
    }
  }

  async recordCheckFailure(id: string, errorMsg: string, checkedAtIso: string): Promise<void> {
    const { data } = await this.client
      .from('web_change_monitors')
      .select('fail_count')
      .eq('id', id)
      .maybeSingle();
    const nextFail = (data?.fail_count ?? 0) + 1;
    await this.client
      .from('web_change_monitors')
      .update({
        fail_count: nextFail,
        last_error: errorMsg.slice(0, 300),
        last_checked_at: checkedAtIso,
      })
      .eq('id', id);
  }
}

export class SupabasePriceMonitorRepository implements PriceMonitorRepository {
  constructor(private readonly client: TypedSupabaseClient) {}

  private mapRow(row: Database['public']['Tables']['price_monitors']['Row']): PriceMonitorRecord {
    return {
      id: row.id,
      shortId: row.short_id,
      userId: row.user_id,
      chatId: row.chat_id,
      label: row.label,
      url: row.url,
      currency: row.currency,
      targetPrice: row.target_price,
      lastPrice: row.last_price,
      intervalMinutes: row.interval_minutes,
      failCount: row.fail_count,
      lastError: row.last_error,
      lastCheckedAt: row.last_checked_at,
      isEnabled: row.is_enabled,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  async createMonitor(input: {
    shortId: string;
    userId: string;
    chatId: string;
    label: string;
    url: string;
    currency: string;
    targetPrice: number | null;
    lastPrice: number | null;
    intervalMinutes: number;
  }): Promise<PriceMonitorRecord> {
    const now = new Date().toISOString();
    const { data, error } = await this.client
      .from('price_monitors')
      .insert({
        short_id: input.shortId,
        user_id: input.userId,
        chat_id: input.chatId,
        label: input.label,
        url: input.url,
        currency: input.currency,
        target_price: input.targetPrice,
        last_price: input.lastPrice,
        interval_minutes: input.intervalMinutes,
        last_checked_at: now,
        is_enabled: true,
      })
      .select()
      .single();

    if (error || !data) {
      throw new Error(`Supabase price_monitors insert failed: ${error?.message ?? 'no row'}`);
    }
    return this.mapRow(data);
  }

  async listByUser(userId: string): Promise<PriceMonitorRecord[]> {
    const { data, error } = await this.client
      .from('price_monitors')
      .select('*')
      .eq('user_id', userId)
      .order('created_at', { ascending: true });

    if (error) {
      throw new Error(`Supabase price_monitors list failed: ${error.message}`);
    }
    return (data ?? []).map((r) => this.mapRow(r));
  }

  async getByUser(userId: string, shortId: string): Promise<PriceMonitorRecord | null> {
    const { data, error } = await this.client
      .from('price_monitors')
      .select('*')
      .eq('user_id', userId)
      .ilike('short_id', shortId.trim())
      .maybeSingle();

    if (error) {
      throw new Error(`Supabase price_monitors get failed: ${error.message}`);
    }
    return data ? this.mapRow(data) : null;
  }

  async listDue(nowIso: string, limit = 10): Promise<PriceMonitorRecord[]> {
    const { data, error } = await this.client
      .from('price_monitors')
      .select('*')
      .eq('is_enabled', true)
      .order('last_checked_at', { ascending: true, nullsFirst: true })
      .limit(limit * 3);

    if (error) {
      throw new Error(`Supabase price_monitors listDue failed: ${error.message}`);
    }
    const nowMs = new Date(nowIso).getTime();
    return (data ?? [])
      .map((r) => this.mapRow(r))
      .filter((r) => isDue(r.isEnabled, r.lastCheckedAt, r.intervalMinutes, r.failCount, nowMs))
      .slice(0, limit);
  }

  async setEnabled(userId: string, shortId: string, isEnabled: boolean): Promise<boolean> {
    const { data, error } = await this.client
      .from('price_monitors')
      .update({ is_enabled: isEnabled, ...(isEnabled ? { fail_count: 0 } : {}) })
      .eq('user_id', userId)
      .ilike('short_id', shortId.trim())
      .select('id');

    if (error) {
      throw new Error(`Supabase price_monitors setEnabled failed: ${error.message}`);
    }
    return (data?.length ?? 0) > 0;
  }

  async deleteByUser(userId: string, shortId: string): Promise<boolean> {
    const { data, error } = await this.client
      .from('price_monitors')
      .delete()
      .eq('user_id', userId)
      .ilike('short_id', shortId.trim())
      .select('id');

    if (error) {
      throw new Error(`Supabase price_monitors delete failed: ${error.message}`);
    }
    return (data?.length ?? 0) > 0;
  }

  async recordCheckSuccess(
    id: string,
    lastPrice: number | null,
    currency: string,
    checkedAtIso: string,
  ): Promise<void> {
    const { error } = await this.client
      .from('price_monitors')
      .update({
        last_price: lastPrice,
        currency,
        fail_count: 0,
        last_error: null,
        last_checked_at: checkedAtIso,
      })
      .eq('id', id);

    if (error) {
      throw new Error(`Supabase price_monitors recordCheckSuccess failed: ${error.message}`);
    }
  }

  async recordCheckFailure(id: string, errorMsg: string, checkedAtIso: string): Promise<void> {
    const { data } = await this.client
      .from('price_monitors')
      .select('fail_count')
      .eq('id', id)
      .maybeSingle();
    const nextFail = (data?.fail_count ?? 0) + 1;
    await this.client
      .from('price_monitors')
      .update({
        fail_count: nextFail,
        last_error: errorMsg.slice(0, 300),
        last_checked_at: checkedAtIso,
      })
      .eq('id', id);
  }
}
