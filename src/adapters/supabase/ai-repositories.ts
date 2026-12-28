import type {
  AIMemoryRepository,
  AIPersonaRecord,
  AIPersonaRepository,
  AIUserMemoryRecord,
} from '../../core/repositories.js';
import type { TypedSupabaseClient } from './client.js';

export class SupabaseAIMemoryRepository implements AIMemoryRepository {
  constructor(private readonly client: TypedSupabaseClient) {}

  async addMemory(input: {
    shortId: string;
    userId: string;
    fact: string;
  }): Promise<AIUserMemoryRecord> {
    const { data, error } = await this.client
      .from('ai_user_memories')
      .insert({
        short_id: input.shortId,
        user_id: input.userId,
        fact: input.fact,
      })
      .select()
      .single();

    if (error || !data) {
      throw new Error(`Supabase ai_user_memories insert failed: ${error?.message ?? 'no row'}`);
    }
    return {
      id: data.id,
      shortId: data.short_id,
      userId: data.user_id,
      fact: data.fact,
      createdAt: data.created_at,
      updatedAt: data.updated_at,
    };
  }

  async listByUser(userId: string): Promise<AIUserMemoryRecord[]> {
    const { data, error } = await this.client
      .from('ai_user_memories')
      .select('*')
      .eq('user_id', userId)
      .order('created_at', { ascending: true });

    if (error) {
      throw new Error(`Supabase ai_user_memories list failed: ${error.message}`);
    }
    return (data ?? []).map((row) => ({
      id: row.id,
      shortId: row.short_id,
      userId: row.user_id,
      fact: row.fact,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));
  }

  async deleteByUser(userId: string, shortId: string): Promise<boolean> {
    const { data, error } = await this.client
      .from('ai_user_memories')
      .delete()
      .eq('user_id', userId)
      .ilike('short_id', shortId.trim())
      .select('id');

    if (error) {
      throw new Error(`Supabase ai_user_memories delete failed: ${error.message}`);
    }
    return (data?.length ?? 0) > 0;
  }

  async clearByUser(userId: string): Promise<number> {
    const { data, error } = await this.client
      .from('ai_user_memories')
      .delete()
      .eq('user_id', userId)
      .select('id');

    if (error) {
      throw new Error(`Supabase ai_user_memories clear failed: ${error.message}`);
    }
    return data?.length ?? 0;
  }
}

export class SupabaseAIPersonaRepository implements AIPersonaRepository {
  constructor(private readonly client: TypedSupabaseClient) {}

  async createPersona(input: {
    shortId: string;
    userId: string;
    name: string;
    systemPrompt: string;
  }): Promise<AIPersonaRecord> {
    const { data, error } = await this.client
      .from('ai_personas')
      .insert({
        short_id: input.shortId,
        user_id: input.userId,
        name: input.name,
        system_prompt: input.systemPrompt,
        is_active: false,
      })
      .select()
      .single();

    if (error || !data) {
      throw new Error(`Supabase ai_personas insert failed: ${error?.message ?? 'no row'}`);
    }
    return {
      id: data.id,
      shortId: data.short_id,
      userId: data.user_id,
      name: data.name,
      systemPrompt: data.system_prompt,
      isActive: data.is_active,
      createdAt: data.created_at,
      updatedAt: data.updated_at,
    };
  }

  async listByUser(userId: string): Promise<AIPersonaRecord[]> {
    const { data, error } = await this.client
      .from('ai_personas')
      .select('*')
      .eq('user_id', userId)
      .order('created_at', { ascending: true });

    if (error) {
      throw new Error(`Supabase ai_personas list failed: ${error.message}`);
    }
    return (data ?? []).map((row) => ({
      id: row.id,
      shortId: row.short_id,
      userId: row.user_id,
      name: row.name,
      systemPrompt: row.system_prompt,
      isActive: row.is_active,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));
  }

  async getActiveByUser(userId: string): Promise<AIPersonaRecord | null> {
    const { data, error } = await this.client
      .from('ai_personas')
      .select('*')
      .eq('user_id', userId)
      .eq('is_active', true)
      .maybeSingle();

    if (error) {
      throw new Error(`Supabase ai_personas active lookup failed: ${error.message}`);
    }
    if (!data) return null;
    return {
      id: data.id,
      shortId: data.short_id,
      userId: data.user_id,
      name: data.name,
      systemPrompt: data.system_prompt,
      isActive: data.is_active,
      createdAt: data.created_at,
      updatedAt: data.updated_at,
    };
  }

  async setActiveByUser(userId: string, shortId: string | null): Promise<boolean> {
    await this.client.from('ai_personas').update({ is_active: false }).eq('user_id', userId);
    if (shortId === null) {
      return true;
    }
    const { data, error } = await this.client
      .from('ai_personas')
      .update({ is_active: true })
      .eq('user_id', userId)
      .ilike('short_id', shortId.trim())
      .select('id');

    if (error) {
      throw new Error(`Supabase ai_personas setActive failed: ${error.message}`);
    }
    return (data?.length ?? 0) > 0;
  }

  async deleteByUser(userId: string, shortId: string): Promise<boolean> {
    const { data, error } = await this.client
      .from('ai_personas')
      .delete()
      .eq('user_id', userId)
      .ilike('short_id', shortId.trim())
      .select('id');

    if (error) {
      throw new Error(`Supabase ai_personas delete failed: ${error.message}`);
    }
    return (data?.length ?? 0) > 0;
  }
}
