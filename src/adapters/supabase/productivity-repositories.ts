import type { SupabaseClient } from '@supabase/supabase-js';
import type {
  BookmarkRecord,
  BookmarkRepository,
  CountdownRecord,
  CountdownRepository,
  DailyBriefingRecord,
  DailyBriefingRepository,
  NoteRecord,
  NoteRepository,
  PomodoroPhase,
  PomodoroRepository,
  PomodoroSessionRecord,
  TodoPriority,
  TodoRecord,
  TodoRepository,
} from '../../core/repositories.js';
import type { Database } from './database.types.js';

type TypedSupabaseClient = SupabaseClient<Database>;

export class SupabaseTodoRepository implements TodoRepository {
  constructor(private readonly client: TypedSupabaseClient) {}

  private mapRow(row: Database['public']['Tables']['user_todos']['Row']): TodoRecord {
    return {
      id: row.id,
      shortId: row.short_id,
      userId: row.user_id,
      title: row.title,
      category: row.category,
      priority: row.priority,
      dueAt: row.due_at,
      isDone: row.is_done,
      doneAt: row.done_at,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  async createTodo(input: {
    shortId: string;
    userId: string;
    title: string;
    category?: string;
    priority?: TodoPriority;
    dueAt?: Date | null;
  }): Promise<TodoRecord> {
    const { data, error } = await this.client
      .from('user_todos')
      .insert({
        short_id: input.shortId,
        user_id: input.userId,
        title: input.title,
        category: input.category ?? 'general',
        priority: input.priority ?? 'medium',
        due_at: input.dueAt ? input.dueAt.toISOString() : null,
      })
      .select()
      .single();

    if (error || !data) {
      throw new Error(`Supabase user_todos insert failed: ${error?.message ?? 'no row'}`);
    }
    return this.mapRow(data);
  }

  async listByUser(
    userId: string,
    filter?: { status?: 'active' | 'done' | 'all'; category?: string },
  ): Promise<TodoRecord[]> {
    let query = this.client
      .from('user_todos')
      .select('*')
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .limit(50);

    const status = filter?.status ?? 'active';
    if (status === 'active') query = query.eq('is_done', false);
    if (status === 'done') query = query.eq('is_done', true);
    if (filter?.category) query = query.eq('category', filter.category);

    const { data, error } = await query;
    if (error) {
      throw new Error(`Supabase user_todos list failed: ${error.message}`);
    }
    return (data ?? []).map((r) => this.mapRow(r));
  }

  async markDone(userId: string, shortId: string): Promise<TodoRecord | null> {
    const { data, error } = await this.client
      .from('user_todos')
      .update({ is_done: true, done_at: new Date().toISOString() })
      .eq('user_id', userId)
      .eq('short_id', shortId.trim())
      .select()
      .maybeSingle();

    if (error) {
      throw new Error(`Supabase user_todos markDone failed: ${error.message}`);
    }
    return data ? this.mapRow(data) : null;
  }

  async updateTitle(userId: string, shortId: string, title: string): Promise<TodoRecord | null> {
    const { data, error } = await this.client
      .from('user_todos')
      .update({ title })
      .eq('user_id', userId)
      .eq('short_id', shortId.trim())
      .select()
      .maybeSingle();

    if (error) {
      throw new Error(`Supabase user_todos updateTitle failed: ${error.message}`);
    }
    return data ? this.mapRow(data) : null;
  }

  async deleteByUser(userId: string, shortId: string): Promise<boolean> {
    const { data, error } = await this.client
      .from('user_todos')
      .delete()
      .eq('user_id', userId)
      .eq('short_id', shortId.trim())
      .select('id')
      .maybeSingle();

    if (error) {
      throw new Error(`Supabase user_todos delete failed: ${error.message}`);
    }
    return Boolean(data);
  }
}

export class SupabaseNoteRepository implements NoteRepository {
  constructor(private readonly client: TypedSupabaseClient) {}

  private mapRow(row: Database['public']['Tables']['user_notes']['Row']): NoteRecord {
    return {
      id: row.id,
      shortId: row.short_id,
      userId: row.user_id,
      title: row.title,
      content: row.content,
      tags: Array.isArray(row.tags) ? row.tags : [],
      isPinned: row.is_pinned,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  async createNote(input: {
    shortId: string;
    userId: string;
    title: string;
    content: string;
    tags?: string[];
  }): Promise<NoteRecord> {
    const { data, error } = await this.client
      .from('user_notes')
      .insert({
        short_id: input.shortId,
        user_id: input.userId,
        title: input.title,
        content: input.content,
        tags: input.tags ?? [],
      })
      .select()
      .single();

    if (error || !data) {
      throw new Error(`Supabase user_notes insert failed: ${error?.message ?? 'no row'}`);
    }
    return this.mapRow(data);
  }

  async listByUser(userId: string, limit = 20): Promise<NoteRecord[]> {
    const { data, error } = await this.client
      .from('user_notes')
      .select('*')
      .eq('user_id', userId)
      .order('is_pinned', { ascending: false })
      .order('updated_at', { ascending: false })
      .limit(limit);

    if (error) {
      throw new Error(`Supabase user_notes list failed: ${error.message}`);
    }
    return (data ?? []).map((r) => this.mapRow(r));
  }

  async getByUser(userId: string, shortId: string): Promise<NoteRecord | null> {
    const { data, error } = await this.client
      .from('user_notes')
      .select('*')
      .eq('user_id', userId)
      .eq('short_id', shortId.trim())
      .maybeSingle();

    if (error) {
      throw new Error(`Supabase user_notes get failed: ${error.message}`);
    }
    return data ? this.mapRow(data) : null;
  }

  async searchByUser(userId: string, query: string): Promise<NoteRecord[]> {
    const all = await this.listByUser(userId, 100);
    const q = query.trim().toLowerCase();
    return all.filter(
      (n) =>
        n.title.toLowerCase().includes(q) ||
        n.content.toLowerCase().includes(q) ||
        n.tags.some((t) => t.toLowerCase().includes(q)),
    );
  }

  async togglePin(userId: string, shortId: string): Promise<NoteRecord | null> {
    const existing = await this.getByUser(userId, shortId);
    if (!existing) return null;

    const { data, error } = await this.client
      .from('user_notes')
      .update({ is_pinned: !existing.isPinned })
      .eq('user_id', userId)
      .eq('short_id', shortId.trim())
      .select()
      .maybeSingle();

    if (error) {
      throw new Error(`Supabase user_notes togglePin failed: ${error.message}`);
    }
    return data ? this.mapRow(data) : null;
  }

  async deleteByUser(userId: string, shortId: string): Promise<boolean> {
    const { data, error } = await this.client
      .from('user_notes')
      .delete()
      .eq('user_id', userId)
      .eq('short_id', shortId.trim())
      .select('id')
      .maybeSingle();

    if (error) {
      throw new Error(`Supabase user_notes delete failed: ${error.message}`);
    }
    return Boolean(data);
  }
}

export class SupabaseCountdownRepository implements CountdownRepository {
  constructor(private readonly client: TypedSupabaseClient) {}

  private mapRow(row: Database['public']['Tables']['user_countdowns']['Row']): CountdownRecord {
    return {
      id: row.id,
      shortId: row.short_id,
      userId: row.user_id,
      chatId: row.chat_id,
      title: row.title,
      targetAt: row.target_at,
      notifyOnReach: row.notify_on_reach,
      notifiedAt: row.notified_at,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  async createCountdown(input: {
    shortId: string;
    userId: string;
    chatId: string;
    title: string;
    targetAt: Date;
    notifyOnReach?: boolean;
  }): Promise<CountdownRecord> {
    const { data, error } = await this.client
      .from('user_countdowns')
      .insert({
        short_id: input.shortId,
        user_id: input.userId,
        chat_id: input.chatId,
        title: input.title,
        target_at: input.targetAt.toISOString(),
        notify_on_reach: input.notifyOnReach ?? true,
      })
      .select()
      .single();

    if (error || !data) {
      throw new Error(`Supabase user_countdowns insert failed: ${error?.message ?? 'no row'}`);
    }
    return this.mapRow(data);
  }

  async listByUser(userId: string): Promise<CountdownRecord[]> {
    const { data, error } = await this.client
      .from('user_countdowns')
      .select('*')
      .eq('user_id', userId)
      .order('target_at', { ascending: true })
      .limit(30);

    if (error) {
      throw new Error(`Supabase user_countdowns list failed: ${error.message}`);
    }
    return (data ?? []).map((r) => this.mapRow(r));
  }

  async deleteByUser(userId: string, shortId: string): Promise<boolean> {
    const { data, error } = await this.client
      .from('user_countdowns')
      .delete()
      .eq('user_id', userId)
      .eq('short_id', shortId.trim())
      .select('id')
      .maybeSingle();

    if (error) {
      throw new Error(`Supabase user_countdowns delete failed: ${error.message}`);
    }
    return Boolean(data);
  }

  async listDueCountdowns(nowIso: string, limit = 10): Promise<CountdownRecord[]> {
    const { data, error } = await this.client
      .from('user_countdowns')
      .select('*')
      .eq('notify_on_reach', true)
      .is('notified_at', null)
      .lte('target_at', nowIso)
      .limit(limit);

    if (error) {
      throw new Error(`Supabase user_countdowns due failed: ${error.message}`);
    }
    return (data ?? []).map((r) => this.mapRow(r));
  }

  async markNotified(id: string, notifiedAtIso: string): Promise<void> {
    const { error } = await this.client
      .from('user_countdowns')
      .update({ notified_at: notifiedAtIso })
      .eq('id', id);

    if (error) {
      throw new Error(`Supabase user_countdowns markNotified failed: ${error.message}`);
    }
  }
}

export class SupabasePomodoroRepository implements PomodoroRepository {
  constructor(private readonly client: TypedSupabaseClient) {}

  private mapRow(row: Database['public']['Tables']['pomodoro_sessions']['Row']): PomodoroSessionRecord {
    return {
      id: row.id,
      userId: row.user_id,
      chatId: row.chat_id,
      label: row.label,
      phase: row.phase,
      workMinutes: row.work_minutes,
      breakMinutes: row.break_minutes,
      roundsTotal: row.rounds_total,
      roundsDone: row.rounds_done,
      phaseEndsAt: row.phase_ends_at,
      isActive: row.is_active,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  async getActiveByUser(userId: string): Promise<PomodoroSessionRecord | null> {
    const { data, error } = await this.client
      .from('pomodoro_sessions')
      .select('*')
      .eq('user_id', userId)
      .eq('is_active', true)
      .maybeSingle();

    if (error) {
      throw new Error(`Supabase pomodoro_sessions getActive failed: ${error.message}`);
    }
    return data ? this.mapRow(data) : null;
  }

  async startSession(input: {
    userId: string;
    chatId: string;
    label: string | null;
    workMinutes: number;
    breakMinutes: number;
    roundsTotal: number;
    phaseEndsAt: Date;
  }): Promise<PomodoroSessionRecord> {
    await this.stopActiveByUser(input.userId);
    const { data, error } = await this.client
      .from('pomodoro_sessions')
      .insert({
        user_id: input.userId,
        chat_id: input.chatId,
        label: input.label,
        phase: 'work',
        work_minutes: input.workMinutes,
        break_minutes: input.breakMinutes,
        rounds_total: input.roundsTotal,
        rounds_done: 0,
        phase_ends_at: input.phaseEndsAt.toISOString(),
        is_active: true,
      })
      .select()
      .single();

    if (error || !data) {
      throw new Error(`Supabase pomodoro_sessions insert failed: ${error?.message ?? 'no row'}`);
    }
    return this.mapRow(data);
  }

  async stopActiveByUser(userId: string): Promise<PomodoroSessionRecord | null> {
    const { data, error } = await this.client
      .from('pomodoro_sessions')
      .update({ is_active: false, phase: 'cancelled' })
      .eq('user_id', userId)
      .eq('is_active', true)
      .select()
      .maybeSingle();

    if (error) {
      throw new Error(`Supabase pomodoro_sessions stop failed: ${error.message}`);
    }
    return data ? this.mapRow(data) : null;
  }

  async listDueSessions(nowIso: string, limit = 10): Promise<PomodoroSessionRecord[]> {
    const { data, error } = await this.client
      .from('pomodoro_sessions')
      .select('*')
      .eq('is_active', true)
      .lte('phase_ends_at', nowIso)
      .limit(limit);

    if (error) {
      throw new Error(`Supabase pomodoro_sessions due failed: ${error.message}`);
    }
    return (data ?? []).map((r) => this.mapRow(r));
  }

  async updateSessionState(
    id: string,
    update: {
      phase: PomodoroPhase;
      roundsDone: number;
      phaseEndsAt: Date;
      isActive: boolean;
    },
  ): Promise<void> {
    const { error } = await this.client
      .from('pomodoro_sessions')
      .update({
        phase: update.phase,
        rounds_done: update.roundsDone,
        phase_ends_at: update.phaseEndsAt.toISOString(),
        is_active: update.isActive,
      })
      .eq('id', id);

    if (error) {
      throw new Error(`Supabase pomodoro_sessions update failed: ${error.message}`);
    }
  }
}

export class SupabaseDailyBriefingRepository implements DailyBriefingRepository {
  constructor(private readonly client: TypedSupabaseClient) {}

  private mapRow(row: Database['public']['Tables']['daily_briefing_settings']['Row']): DailyBriefingRecord {
    return {
      userId: row.user_id,
      chatId: row.chat_id,
      enabled: row.enabled,
      sendTimeWib: row.send_time_wib,
      includeWeatherCity: row.include_weather_city,
      lastSentDate: row.last_sent_date,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  async getByUser(userId: string): Promise<DailyBriefingRecord | null> {
    const { data, error } = await this.client
      .from('daily_briefing_settings')
      .select('*')
      .eq('user_id', userId)
      .maybeSingle();

    if (error) {
      throw new Error(`Supabase daily_briefing_settings get failed: ${error.message}`);
    }
    return data ? this.mapRow(data) : null;
  }

  async upsertSettings(
    userId: string,
    input: {
      chatId: string;
      enabled: boolean;
      sendTimeWib?: string;
      includeWeatherCity?: string | null;
    },
  ): Promise<DailyBriefingRecord> {
    const prev = await this.getByUser(userId);
    const { data, error } = await this.client
      .from('daily_briefing_settings')
      .upsert(
        {
          user_id: userId,
          chat_id: input.chatId,
          enabled: input.enabled,
          send_time_wib: input.sendTimeWib ?? prev?.sendTimeWib ?? '07:00',
          include_weather_city:
            input.includeWeatherCity !== undefined
              ? input.includeWeatherCity
              : (prev?.includeWeatherCity ?? null),
        },
        { onConflict: 'user_id' },
      )
      .select()
      .single();

    if (error || !data) {
      throw new Error(`Supabase daily_briefing_settings upsert failed: ${error?.message ?? 'no row'}`);
    }
    return this.mapRow(data);
  }

  async listDueBriefings(
    currentTimeWib: string,
    todayDateWib: string,
  ): Promise<DailyBriefingRecord[]> {
    const { data, error } = await this.client
      .from('daily_briefing_settings')
      .select('*')
      .eq('enabled', true)
      .lte('send_time_wib', currentTimeWib)
      .limit(50);

    if (error) {
      throw new Error(`Supabase daily_briefing_settings due failed: ${error.message}`);
    }
    return (data ?? [])
      .map((r) => this.mapRow(r))
      .filter((b) => b.lastSentDate !== todayDateWib);
  }

  async markSent(userId: string, dateWib: string): Promise<boolean> {
    const { data, error } = await this.client
      .from('daily_briefing_settings')
      .update({ last_sent_date: dateWib })
      .eq('user_id', userId)
      .or(`last_sent_date.is.null,last_sent_date.neq.${dateWib}`)
      .select('user_id')
      .maybeSingle();

    if (error) {
      throw new Error(`Supabase daily_briefing_settings markSent failed: ${error.message}`);
    }
    return Boolean(data);
  }
}

export class SupabaseBookmarkRepository implements BookmarkRepository {
  constructor(private readonly client: TypedSupabaseClient) {}

  private mapRow(row: Database['public']['Tables']['user_bookmarks']['Row']): BookmarkRecord {
    return {
      id: row.id,
      shortId: row.short_id,
      userId: row.user_id,
      title: row.title,
      url: row.url,
      tags: Array.isArray(row.tags) ? row.tags : [],
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  async createBookmark(input: {
    shortId: string;
    userId: string;
    title: string;
    url: string;
    tags?: string[];
  }): Promise<BookmarkRecord> {
    const { data, error } = await this.client
      .from('user_bookmarks')
      .insert({
        short_id: input.shortId,
        user_id: input.userId,
        title: input.title,
        url: input.url,
        tags: input.tags ?? [],
      })
      .select()
      .single();

    if (error || !data) {
      throw new Error(`Supabase user_bookmarks insert failed: ${error?.message ?? 'no row'}`);
    }
    return this.mapRow(data);
  }

  async listByUser(userId: string, query?: string): Promise<BookmarkRecord[]> {
    const { data, error } = await this.client
      .from('user_bookmarks')
      .select('*')
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .limit(50);

    if (error) {
      throw new Error(`Supabase user_bookmarks list failed: ${error.message}`);
    }
    const items = (data ?? []).map((r) => this.mapRow(r));
    const q = query?.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (b) =>
        b.title.toLowerCase().includes(q) ||
        b.url.toLowerCase().includes(q) ||
        b.tags.some((t) => t.toLowerCase().includes(q)),
    );
  }

  async deleteByUser(userId: string, shortId: string): Promise<boolean> {
    const { data, error } = await this.client
      .from('user_bookmarks')
      .delete()
      .eq('user_id', userId)
      .eq('short_id', shortId.trim())
      .select('id')
      .maybeSingle();

    if (error) {
      throw new Error(`Supabase user_bookmarks delete failed: ${error.message}`);
    }
    return Boolean(data);
  }
}
