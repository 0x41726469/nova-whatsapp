import type { SupabaseClient } from '@supabase/supabase-js';
import type {
  CalendarEventRecord,
  CalendarEventRepository,
  KnowledgeBaseEntryRecord,
  KnowledgeBaseRepository,
  VoiceNoteRecord,
  VoiceNoteRepository,
} from '../../core/repositories.js';
import type { Database } from './database.types.js';

type TypedSupabaseClient = SupabaseClient<Database>;

export class SupabaseCalendarEventRepository implements CalendarEventRepository {
  constructor(private readonly client: TypedSupabaseClient) {}

  private mapRow(row: Database['public']['Tables']['user_calendar_events']['Row']): CalendarEventRecord {
    return {
      id: row.id,
      shortId: row.short_id,
      userId: row.user_id,
      uid: row.uid,
      title: row.title,
      description: row.description,
      location: row.location,
      startAt: row.start_at,
      endAt: row.end_at,
      allDay: row.all_day,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  async upsertEvent(input: {
    shortId: string;
    userId: string;
    uid: string;
    title: string;
    description?: string | null;
    location?: string | null;
    startAt: Date;
    endAt?: Date | null;
    allDay?: boolean;
  }): Promise<{ event: CalendarEventRecord; created: boolean }> {
    const { data: existing } = await this.client
      .from('user_calendar_events')
      .select('id')
      .eq('user_id', input.userId)
      .eq('uid', input.uid)
      .maybeSingle();

    const { data, error } = await this.client
      .from('user_calendar_events')
      .upsert(
        {
          short_id: input.shortId,
          user_id: input.userId,
          uid: input.uid,
          title: input.title,
          description: input.description ?? null,
          location: input.location ?? null,
          start_at: input.startAt.toISOString(),
          end_at: input.endAt ? input.endAt.toISOString() : null,
          all_day: input.allDay ?? false,
        },
        { onConflict: 'user_id,uid' },
      )
      .select()
      .single();

    if (error || !data) {
      throw new Error(`Supabase user_calendar_events upsert failed: ${error?.message ?? 'no row'}`);
    }
    return { event: this.mapRow(data), created: !existing };
  }

  async listByUser(
    userId: string,
    range?: { fromIso?: string; toIso?: string },
  ): Promise<CalendarEventRecord[]> {
    let query = this.client
      .from('user_calendar_events')
      .select('*')
      .eq('user_id', userId)
      .order('start_at', { ascending: true })
      .limit(100);

    if (range?.fromIso) query = query.gte('start_at', range.fromIso);
    if (range?.toIso) query = query.lte('start_at', range.toIso);

    const { data, error } = await query;
    if (error) {
      throw new Error(`Supabase user_calendar_events list failed: ${error.message}`);
    }
    return (data ?? []).map((r) => this.mapRow(r));
  }

  async deleteByUser(userId: string, shortId: string): Promise<boolean> {
    const { data, error } = await this.client
      .from('user_calendar_events')
      .delete()
      .eq('user_id', userId)
      .eq('short_id', shortId.trim())
      .select('id')
      .maybeSingle();

    if (error) {
      throw new Error(`Supabase user_calendar_events delete failed: ${error.message}`);
    }
    return Boolean(data);
  }
}

export class SupabaseVoiceNoteRepository implements VoiceNoteRepository {
  constructor(private readonly client: TypedSupabaseClient) {}

  private mapRow(row: Database['public']['Tables']['user_voice_notes']['Row']): VoiceNoteRecord {
    return {
      id: row.id,
      shortId: row.short_id,
      userId: row.user_id,
      title: row.title,
      transcript: row.transcript,
      durationSec: row.duration_sec,
      storageName: row.storage_name,
      mimeType: row.mime_type,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  async createVoiceNote(input: {
    shortId: string;
    userId: string;
    title?: string | null;
    transcript?: string | null;
    durationSec?: number | null;
    storageName?: string | null;
    mimeType?: string | null;
  }): Promise<VoiceNoteRecord> {
    const { data, error } = await this.client
      .from('user_voice_notes')
      .insert({
        short_id: input.shortId,
        user_id: input.userId,
        title: input.title ?? null,
        transcript: input.transcript ?? null,
        duration_sec: input.durationSec ?? null,
        storage_name: input.storageName ?? null,
        mime_type: input.mimeType ?? null,
      })
      .select()
      .single();

    if (error || !data) {
      throw new Error(`Supabase user_voice_notes insert failed: ${error?.message ?? 'no row'}`);
    }
    return this.mapRow(data);
  }

  async listByUser(userId: string): Promise<VoiceNoteRecord[]> {
    const { data, error } = await this.client
      .from('user_voice_notes')
      .select('*')
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .limit(50);

    if (error) {
      throw new Error(`Supabase user_voice_notes list failed: ${error.message}`);
    }
    return (data ?? []).map((r) => this.mapRow(r));
  }

  async getByUser(userId: string, shortId: string): Promise<VoiceNoteRecord | null> {
    const { data, error } = await this.client
      .from('user_voice_notes')
      .select('*')
      .eq('user_id', userId)
      .eq('short_id', shortId.trim())
      .maybeSingle();

    if (error) {
      throw new Error(`Supabase user_voice_notes get failed: ${error.message}`);
    }
    return data ? this.mapRow(data) : null;
  }

  async searchByUser(userId: string, query: string): Promise<VoiceNoteRecord[]> {
    const all = await this.listByUser(userId);
    const q = query.trim().toLowerCase();
    return all.filter(
      (v) =>
        (v.title?.toLowerCase().includes(q) ?? false) ||
        (v.transcript?.toLowerCase().includes(q) ?? false),
    );
  }

  async deleteByUser(userId: string, shortId: string): Promise<VoiceNoteRecord | null> {
    const { data, error } = await this.client
      .from('user_voice_notes')
      .delete()
      .eq('user_id', userId)
      .eq('short_id', shortId.trim())
      .select()
      .maybeSingle();

    if (error) {
      throw new Error(`Supabase user_voice_notes delete failed: ${error.message}`);
    }
    return data ? this.mapRow(data) : null;
  }
}

export class SupabaseKnowledgeBaseRepository implements KnowledgeBaseRepository {
  constructor(private readonly client: TypedSupabaseClient) {}

  private mapRow(row: Database['public']['Tables']['user_kb_entries']['Row']): KnowledgeBaseEntryRecord {
    return {
      id: row.id,
      shortId: row.short_id,
      userId: row.user_id,
      title: row.title,
      content: row.content,
      sourceUrl: row.source_url,
      tags: Array.isArray(row.tags) ? row.tags : [],
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  async createEntry(input: {
    shortId: string;
    userId: string;
    title: string;
    content: string;
    sourceUrl?: string | null;
    tags?: string[];
  }): Promise<KnowledgeBaseEntryRecord> {
    const { data, error } = await this.client
      .from('user_kb_entries')
      .insert({
        short_id: input.shortId,
        user_id: input.userId,
        title: input.title,
        content: input.content,
        source_url: input.sourceUrl ?? null,
        tags: input.tags ?? [],
      })
      .select()
      .single();

    if (error || !data) {
      throw new Error(`Supabase user_kb_entries insert failed: ${error?.message ?? 'no row'}`);
    }
    return this.mapRow(data);
  }

  async listByUser(userId: string): Promise<KnowledgeBaseEntryRecord[]> {
    const { data, error } = await this.client
      .from('user_kb_entries')
      .select('*')
      .eq('user_id', userId)
      .order('updated_at', { ascending: false })
      .limit(100);

    if (error) {
      throw new Error(`Supabase user_kb_entries list failed: ${error.message}`);
    }
    return (data ?? []).map((r) => this.mapRow(r));
  }

  async getByUser(userId: string, shortId: string): Promise<KnowledgeBaseEntryRecord | null> {
    const { data, error } = await this.client
      .from('user_kb_entries')
      .select('*')
      .eq('user_id', userId)
      .eq('short_id', shortId.trim())
      .maybeSingle();

    if (error) {
      throw new Error(`Supabase user_kb_entries get failed: ${error.message}`);
    }
    return data ? this.mapRow(data) : null;
  }

  async searchByUser(userId: string, query: string): Promise<KnowledgeBaseEntryRecord[]> {
    const all = await this.listByUser(userId);
    const q = query.trim().toLowerCase();
    return all.filter(
      (k) =>
        k.title.toLowerCase().includes(q) ||
        k.content.toLowerCase().includes(q) ||
        k.tags.some((t) => t.toLowerCase().includes(q)),
    );
  }

  async deleteByUser(userId: string, shortId: string): Promise<boolean> {
    const { data, error } = await this.client
      .from('user_kb_entries')
      .delete()
      .eq('user_id', userId)
      .eq('short_id', shortId.trim())
      .select('id')
      .maybeSingle();

    if (error) {
      throw new Error(`Supabase user_kb_entries delete failed: ${error.message}`);
    }
    return Boolean(data);
  }
}
