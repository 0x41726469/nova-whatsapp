import type { SupabaseClient } from '@supabase/supabase-js';
import type {
  BudgetRecord,
  ClipboardRecord,
  ClipboardRepository,
  ExpenseRecord,
  ExpenseRepository,
  ExpenseTxType,
  FileVaultRepository,
  HabitLogRecord,
  HabitRecord,
  HabitRepository,
  JournalRecord,
  JournalRepository,
  UserFileRecord,
} from '../../core/repositories.js';
import type { Database } from './database.types.js';

type TypedSupabaseClient = SupabaseClient<Database>;

export class SupabaseHabitRepository implements HabitRepository {
  constructor(private readonly client: TypedSupabaseClient) {}

  private mapHabit(row: Database['public']['Tables']['user_habits']['Row']): HabitRecord {
    return {
      id: row.id,
      shortId: row.short_id,
      userId: row.user_id,
      name: row.name,
      targetPerWeek: row.target_per_week,
      isActive: row.is_active,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private mapLog(row: Database['public']['Tables']['user_habit_logs']['Row']): HabitLogRecord {
    return {
      id: row.id,
      habitId: row.habit_id,
      userId: row.user_id,
      logDate: row.log_date,
      createdAt: row.created_at,
    };
  }

  async createHabit(input: {
    shortId: string;
    userId: string;
    name: string;
    targetPerWeek?: number;
  }): Promise<HabitRecord> {
    const { data, error } = await this.client
      .from('user_habits')
      .insert({
        short_id: input.shortId,
        user_id: input.userId,
        name: input.name,
        target_per_week: input.targetPerWeek ?? 7,
      })
      .select()
      .single();

    if (error || !data) {
      throw new Error(`Supabase user_habits insert failed: ${error?.message ?? 'no row'}`);
    }
    return this.mapHabit(data);
  }

  async listByUser(userId: string): Promise<HabitRecord[]> {
    const { data, error } = await this.client
      .from('user_habits')
      .select('*')
      .eq('user_id', userId)
      .eq('is_active', true)
      .order('created_at', { ascending: true });

    if (error) {
      throw new Error(`Supabase user_habits list failed: ${error.message}`);
    }
    return (data ?? []).map((r) => this.mapHabit(r));
  }

  async logDone(
    userId: string,
    shortId: string,
    logDate: string,
  ): Promise<{ habit: HabitRecord; alreadyLogged: boolean } | null> {
    const { data: habitRow, error: hErr } = await this.client
      .from('user_habits')
      .select('*')
      .eq('user_id', userId)
      .eq('short_id', shortId.trim())
      .eq('is_active', true)
      .maybeSingle();

    if (hErr) {
      throw new Error(`Supabase user_habits lookup failed: ${hErr.message}`);
    }
    if (!habitRow) return null;

    const { error: lErr } = await this.client.from('user_habit_logs').insert({
      habit_id: habitRow.id,
      user_id: userId,
      log_date: logDate,
    });

    if (lErr) {
      if (lErr.code === '23505') {
        return { habit: this.mapHabit(habitRow), alreadyLogged: true };
      }
      throw new Error(`Supabase user_habit_logs insert failed: ${lErr.message}`);
    }
    return { habit: this.mapHabit(habitRow), alreadyLogged: false };
  }

  async undoLog(userId: string, shortId: string, logDate: string): Promise<boolean> {
    const { data: habitRow } = await this.client
      .from('user_habits')
      .select('id')
      .eq('user_id', userId)
      .eq('short_id', shortId.trim())
      .maybeSingle();

    if (!habitRow) return false;

    const { data, error } = await this.client
      .from('user_habit_logs')
      .delete()
      .eq('habit_id', habitRow.id)
      .eq('user_id', userId)
      .eq('log_date', logDate)
      .select('id')
      .maybeSingle();

    if (error) {
      throw new Error(`Supabase user_habit_logs undo failed: ${error.message}`);
    }
    return Boolean(data);
  }

  async listLogsByUser(userId: string, sinceDate?: string): Promise<HabitLogRecord[]> {
    let query = this.client
      .from('user_habit_logs')
      .select('*')
      .eq('user_id', userId)
      .order('log_date', { ascending: false })
      .limit(1000);

    if (sinceDate) {
      query = query.gte('log_date', sinceDate);
    }

    const { data, error } = await query;
    if (error) {
      throw new Error(`Supabase user_habit_logs list failed: ${error.message}`);
    }
    return (data ?? []).map((r) => this.mapLog(r));
  }

  async deleteByUser(userId: string, shortId: string): Promise<boolean> {
    const { data, error } = await this.client
      .from('user_habits')
      .delete()
      .eq('user_id', userId)
      .eq('short_id', shortId.trim())
      .select('id')
      .maybeSingle();

    if (error) {
      throw new Error(`Supabase user_habits delete failed: ${error.message}`);
    }
    return Boolean(data);
  }
}

export class SupabaseExpenseRepository implements ExpenseRepository {
  constructor(private readonly client: TypedSupabaseClient) {}

  private mapTx(row: Database['public']['Tables']['user_expenses']['Row']): ExpenseRecord {
    return {
      id: row.id,
      shortId: row.short_id,
      userId: row.user_id,
      type: row.type,
      amountIdr: Number(row.amount_idr),
      category: row.category,
      note: row.note,
      txDate: row.tx_date,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private mapBudget(row: Database['public']['Tables']['user_budgets']['Row']): BudgetRecord {
    return {
      id: row.id,
      userId: row.user_id,
      category: row.category,
      monthlyLimitIdr: Number(row.monthly_limit_idr),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  async addTransaction(input: {
    shortId: string;
    userId: string;
    type: ExpenseTxType;
    amountIdr: number;
    category: string;
    note?: string | null;
    txDate: string;
  }): Promise<ExpenseRecord> {
    const { data, error } = await this.client
      .from('user_expenses')
      .insert({
        short_id: input.shortId,
        user_id: input.userId,
        type: input.type,
        amount_idr: input.amountIdr,
        category: input.category,
        note: input.note ?? null,
        tx_date: input.txDate,
      })
      .select()
      .single();

    if (error || !data) {
      throw new Error(`Supabase user_expenses insert failed: ${error?.message ?? 'no row'}`);
    }
    return this.mapTx(data);
  }

  async listByUser(
    userId: string,
    filter?: { monthWib?: string; txDate?: string },
  ): Promise<ExpenseRecord[]> {
    let query = this.client
      .from('user_expenses')
      .select('*')
      .eq('user_id', userId)
      .order('tx_date', { ascending: false })
      .order('created_at', { ascending: false })
      .limit(200);

    if (filter?.txDate) {
      query = query.eq('tx_date', filter.txDate);
    } else if (filter?.monthWib) {
      query = query.gte('tx_date', `${filter.monthWib}-01`).lte('tx_date', `${filter.monthWib}-31`);
    }

    const { data, error } = await query;
    if (error) {
      throw new Error(`Supabase user_expenses list failed: ${error.message}`);
    }
    return (data ?? []).map((r) => this.mapTx(r));
  }

  async deleteByUser(userId: string, shortId: string): Promise<boolean> {
    const { data, error } = await this.client
      .from('user_expenses')
      .delete()
      .eq('user_id', userId)
      .eq('short_id', shortId.trim())
      .select('id')
      .maybeSingle();

    if (error) {
      throw new Error(`Supabase user_expenses delete failed: ${error.message}`);
    }
    return Boolean(data);
  }

  async setBudget(
    userId: string,
    category: string,
    monthlyLimitIdr: number,
  ): Promise<BudgetRecord> {
    const { data, error } = await this.client
      .from('user_budgets')
      .upsert(
        {
          user_id: userId,
          category,
          monthly_limit_idr: monthlyLimitIdr,
        },
        { onConflict: 'user_id,category' },
      )
      .select()
      .single();

    if (error || !data) {
      throw new Error(`Supabase user_budgets upsert failed: ${error?.message ?? 'no row'}`);
    }
    return this.mapBudget(data);
  }

  async listBudgets(userId: string): Promise<BudgetRecord[]> {
    const { data, error } = await this.client
      .from('user_budgets')
      .select('*')
      .eq('user_id', userId);

    if (error) {
      throw new Error(`Supabase user_budgets list failed: ${error.message}`);
    }
    return (data ?? []).map((r) => this.mapBudget(r));
  }

  async deleteBudget(userId: string, category: string): Promise<boolean> {
    const { data, error } = await this.client
      .from('user_budgets')
      .delete()
      .eq('user_id', userId)
      .eq('category', category)
      .select('id')
      .maybeSingle();

    if (error) {
      throw new Error(`Supabase user_budgets delete failed: ${error.message}`);
    }
    return Boolean(data);
  }
}

export class SupabaseJournalRepository implements JournalRepository {
  constructor(private readonly client: TypedSupabaseClient) {}

  private mapRow(row: Database['public']['Tables']['user_journals']['Row']): JournalRecord {
    return {
      id: row.id,
      shortId: row.short_id,
      userId: row.user_id,
      entryDate: row.entry_date,
      mood: row.mood,
      content: row.content,
      tags: Array.isArray(row.tags) ? row.tags : [],
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  async createEntry(input: {
    shortId: string;
    userId: string;
    entryDate: string;
    mood?: string | null;
    content: string;
    tags?: string[];
  }): Promise<JournalRecord> {
    const { data, error } = await this.client
      .from('user_journals')
      .insert({
        short_id: input.shortId,
        user_id: input.userId,
        entry_date: input.entryDate,
        mood: input.mood ?? null,
        content: input.content,
        tags: input.tags ?? [],
      })
      .select()
      .single();

    if (error || !data) {
      throw new Error(`Supabase user_journals insert failed: ${error?.message ?? 'no row'}`);
    }
    return this.mapRow(data);
  }

  async listByUser(userId: string, monthWib?: string): Promise<JournalRecord[]> {
    let query = this.client
      .from('user_journals')
      .select('*')
      .eq('user_id', userId)
      .order('entry_date', { ascending: false })
      .order('created_at', { ascending: false })
      .limit(100);

    if (monthWib) {
      query = query.gte('entry_date', `${monthWib}-01`).lte('entry_date', `${monthWib}-31`);
    }

    const { data, error } = await query;
    if (error) {
      throw new Error(`Supabase user_journals list failed: ${error.message}`);
    }
    return (data ?? []).map((r) => this.mapRow(r));
  }

  async getByUser(userId: string, shortId: string): Promise<JournalRecord | null> {
    const { data, error } = await this.client
      .from('user_journals')
      .select('*')
      .eq('user_id', userId)
      .eq('short_id', shortId.trim())
      .maybeSingle();

    if (error) {
      throw new Error(`Supabase user_journals get failed: ${error.message}`);
    }
    return data ? this.mapRow(data) : null;
  }

  async searchByUser(userId: string, query: string): Promise<JournalRecord[]> {
    const all = await this.listByUser(userId);
    const q = query.trim().toLowerCase();
    return all.filter(
      (j) =>
        j.content.toLowerCase().includes(q) ||
        (j.mood?.toLowerCase().includes(q) ?? false) ||
        j.tags.some((t) => t.toLowerCase().includes(q)),
    );
  }

  async deleteByUser(userId: string, shortId: string): Promise<boolean> {
    const { data, error } = await this.client
      .from('user_journals')
      .delete()
      .eq('user_id', userId)
      .eq('short_id', shortId.trim())
      .select('id')
      .maybeSingle();

    if (error) {
      throw new Error(`Supabase user_journals delete failed: ${error.message}`);
    }
    return Boolean(data);
  }
}

export class SupabaseClipboardRepository implements ClipboardRepository {
  constructor(private readonly client: TypedSupabaseClient) {}

  private mapRow(row: Database['public']['Tables']['user_clips']['Row']): ClipboardRecord {
    return {
      id: row.id,
      shortId: row.short_id,
      userId: row.user_id,
      label: row.label,
      content: row.content,
      isPinned: row.is_pinned,
      expiresAt: row.expires_at,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  async saveClip(input: {
    shortId: string;
    userId: string;
    label?: string | null;
    content: string;
  }): Promise<ClipboardRecord> {
    const { data, error } = await this.client
      .from('user_clips')
      .insert({
        short_id: input.shortId,
        user_id: input.userId,
        label: input.label ?? null,
        content: input.content,
      })
      .select()
      .single();

    if (error || !data) {
      throw new Error(`Supabase user_clips insert failed: ${error?.message ?? 'no row'}`);
    }
    return this.mapRow(data);
  }

  async listByUser(userId: string): Promise<ClipboardRecord[]> {
    const { data, error } = await this.client
      .from('user_clips')
      .select('*')
      .eq('user_id', userId)
      .order('is_pinned', { ascending: false })
      .order('created_at', { ascending: false })
      .limit(50);

    if (error) {
      throw new Error(`Supabase user_clips list failed: ${error.message}`);
    }
    return (data ?? []).map((r) => this.mapRow(r));
  }

  async getByUser(userId: string, shortId: string): Promise<ClipboardRecord | null> {
    const { data, error } = await this.client
      .from('user_clips')
      .select('*')
      .eq('user_id', userId)
      .eq('short_id', shortId.trim())
      .maybeSingle();

    if (error) {
      throw new Error(`Supabase user_clips get failed: ${error.message}`);
    }
    return data ? this.mapRow(data) : null;
  }

  async togglePin(userId: string, shortId: string): Promise<ClipboardRecord | null> {
    const existing = await this.getByUser(userId, shortId);
    if (!existing) return null;

    const { data, error } = await this.client
      .from('user_clips')
      .update({ is_pinned: !existing.isPinned })
      .eq('user_id', userId)
      .eq('short_id', shortId.trim())
      .select()
      .maybeSingle();

    if (error) {
      throw new Error(`Supabase user_clips togglePin failed: ${error.message}`);
    }
    return data ? this.mapRow(data) : null;
  }

  async deleteByUser(userId: string, shortId: string): Promise<boolean> {
    const { data, error } = await this.client
      .from('user_clips')
      .delete()
      .eq('user_id', userId)
      .eq('short_id', shortId.trim())
      .select('id')
      .maybeSingle();

    if (error) {
      throw new Error(`Supabase user_clips delete failed: ${error.message}`);
    }
    return Boolean(data);
  }

  async clearByUser(userId: string): Promise<number> {
    const { data, error } = await this.client
      .from('user_clips')
      .delete()
      .eq('user_id', userId)
      .eq('is_pinned', false)
      .select('id');

    if (error) {
      throw new Error(`Supabase user_clips clear failed: ${error.message}`);
    }
    return (data ?? []).length;
  }
}

export class SupabaseFileVaultRepository implements FileVaultRepository {
  constructor(private readonly client: TypedSupabaseClient) {}

  private mapRow(row: Database['public']['Tables']['user_files']['Row']): UserFileRecord {
    return {
      id: row.id,
      shortId: row.short_id,
      userId: row.user_id,
      displayName: row.display_name,
      storageName: row.storage_name,
      mimeType: row.mime_type,
      sizeBytes: Number(row.size_bytes),
      tag: row.tag,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  async createFile(input: {
    shortId: string;
    userId: string;
    displayName: string;
    storageName: string;
    mimeType: string;
    sizeBytes: number;
    tag?: string | null;
  }): Promise<UserFileRecord> {
    const { data, error } = await this.client
      .from('user_files')
      .insert({
        short_id: input.shortId,
        user_id: input.userId,
        display_name: input.displayName,
        storage_name: input.storageName,
        mime_type: input.mimeType,
        size_bytes: input.sizeBytes,
        tag: input.tag ?? null,
      })
      .select()
      .single();

    if (error || !data) {
      throw new Error(`Supabase user_files insert failed: ${error?.message ?? 'no row'}`);
    }
    return this.mapRow(data);
  }

  async listByUser(userId: string, tag?: string): Promise<UserFileRecord[]> {
    let query = this.client
      .from('user_files')
      .select('*')
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .limit(50);

    if (tag) {
      query = query.eq('tag', tag.trim());
    }

    const { data, error } = await query;
    if (error) {
      throw new Error(`Supabase user_files list failed: ${error.message}`);
    }
    return (data ?? []).map((r) => this.mapRow(r));
  }

  async getByUser(userId: string, shortId: string): Promise<UserFileRecord | null> {
    const { data, error } = await this.client
      .from('user_files')
      .select('*')
      .eq('user_id', userId)
      .eq('short_id', shortId.trim())
      .maybeSingle();

    if (error) {
      throw new Error(`Supabase user_files get failed: ${error.message}`);
    }
    return data ? this.mapRow(data) : null;
  }

  async deleteByUser(userId: string, shortId: string): Promise<UserFileRecord | null> {
    const { data, error } = await this.client
      .from('user_files')
      .delete()
      .eq('user_id', userId)
      .eq('short_id', shortId.trim())
      .select()
      .maybeSingle();

    if (error) {
      throw new Error(`Supabase user_files delete failed: ${error.message}`);
    }
    return data ? this.mapRow(data) : null;
  }

  async getQuotaSummary(userId: string): Promise<{ count: number; totalBytes: number }> {
    const { data, error } = await this.client
      .from('user_files')
      .select('size_bytes')
      .eq('user_id', userId);

    if (error) {
      throw new Error(`Supabase user_files quota failed: ${error.message}`);
    }

    let count = 0;
    let totalBytes = 0;
    for (const row of data ?? []) {
      count += 1;
      totalBytes += Number(row.size_bytes);
    }
    return { count, totalBytes };
  }
}
