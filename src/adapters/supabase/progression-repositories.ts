import type {
  AchievementRepository,
  InventoryRepository,
  ProgressionRepository,
  RpgHeroClass,
  RpgProfileRecord,
  RpgRepository,
  UserAchievementRecord,
  UserInventoryRecord,
  UserXpRecord,
} from '../../core/repositories.js';
import type { TypedSupabaseClient } from './client.js';
import type { Database } from './database.types.js';

type UserXpRow = Database['public']['Tables']['user_xp']['Row'];
type UserInventoryRow = Database['public']['Tables']['user_inventory']['Row'];
type UserAchievementRow = Database['public']['Tables']['user_achievements']['Row'];
type RpgProfileRow = Database['public']['Tables']['rpg_profiles']['Row'];

function mapXpRow(row: UserXpRow): UserXpRecord {
  return {
    userId: row.user_id,
    xp: Number(row.xp),
    level: row.level,
    totalCommands: row.total_commands,
    lastXpAt: row.last_xp_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapInventoryRow(row: UserInventoryRow): UserInventoryRecord {
  return {
    id: row.id,
    userId: row.user_id,
    itemKey: row.item_key,
    qty: row.qty,
    metadata: row.metadata ?? {},
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapAchievementRow(row: UserAchievementRow): UserAchievementRecord {
  return {
    id: row.id,
    userId: row.user_id,
    achievementKey: row.achievement_key,
    unlockedAt: row.unlocked_at,
  };
}

function mapRpgRow(row: RpgProfileRow): RpgProfileRecord {
  return {
    userId: row.user_id,
    heroClass: row.hero_class as RpgHeroClass,
    hp: row.hp,
    maxHp: row.max_hp,
    atk: row.atk,
    def: row.def,
    rpgLevel: row.rpg_level,
    rpgXp: Number(row.rpg_xp),
    stamina: row.stamina,
    wins: row.wins,
    losses: row.losses,
    lastActionAt: row.last_action_at,
    lastStaminaRegenAt: row.last_stamina_regen_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class SupabaseProgressionRepository implements ProgressionRepository {
  constructor(private readonly client: TypedSupabaseClient) {}

  async getByUser(userId: string): Promise<UserXpRecord | null> {
    const { data, error } = await this.client
      .from('user_xp')
      .select('*')
      .eq('user_id', userId)
      .maybeSingle();

    if (error) {
      throw new Error(`Supabase user_xp get failed: ${error.message}`);
    }
    return data ? mapXpRow(data) : null;
  }

  async addXp(input: {
    userId: string;
    deltaXp: number;
    newLevel: number;
    incrementCommands?: boolean;
    awardedAtIso?: string;
  }): Promise<UserXpRecord> {
    const existing = await this.getByUser(input.userId);
    const now = input.awardedAtIso ?? new Date().toISOString();
    const nextXp = Math.max(0, (existing?.xp ?? 0) + Math.max(0, Math.floor(input.deltaXp)));
    const nextLevel = Math.max(1, Math.floor(input.newLevel));
    const nextCommands =
      (existing?.totalCommands ?? 0) + (input.incrementCommands === false ? 0 : 1);

    const { data, error } = await this.client
      .from('user_xp')
      .upsert(
        {
          user_id: input.userId,
          xp: nextXp,
          level: nextLevel,
          total_commands: nextCommands,
          last_xp_at: input.deltaXp > 0 ? now : (existing?.lastXpAt ?? null),
        },
        { onConflict: 'user_id' },
      )
      .select()
      .single();

    if (error || !data) {
      throw new Error(`Supabase user_xp upsert failed: ${error?.message ?? 'no row'}`);
    }
    return mapXpRow(data);
  }

  async getLeaderboard(limit = 10): Promise<UserXpRecord[]> {
    const safeLimit = Math.max(1, Math.min(25, limit));
    const { data, error } = await this.client
      .from('user_xp')
      .select('*')
      .order('xp', { ascending: false })
      .order('updated_at', { ascending: true })
      .limit(safeLimit);

    if (error) {
      throw new Error(`Supabase user_xp leaderboard failed: ${error.message}`);
    }
    return (data ?? []).map(mapXpRow);
  }
}

export class SupabaseInventoryRepository implements InventoryRepository {
  constructor(private readonly client: TypedSupabaseClient) {}

  async listByUser(userId: string): Promise<UserInventoryRecord[]> {
    const { data, error } = await this.client
      .from('user_inventory')
      .select('*')
      .eq('user_id', userId)
      .gt('qty', 0)
      .order('qty', { ascending: false })
      .order('item_key', { ascending: true });

    if (error) {
      throw new Error(`Supabase user_inventory list failed: ${error.message}`);
    }
    return (data ?? []).map(mapInventoryRow);
  }

  async getItem(userId: string, itemKey: string): Promise<UserInventoryRecord | null> {
    const { data, error } = await this.client
      .from('user_inventory')
      .select('*')
      .eq('user_id', userId)
      .eq('item_key', itemKey)
      .maybeSingle();

    if (error) {
      throw new Error(`Supabase user_inventory get failed: ${error.message}`);
    }
    if (!data || data.qty <= 0) {
      return null;
    }
    return mapInventoryRow(data);
  }

  async addItem(input: {
    userId: string;
    itemKey: string;
    qty: number;
    metadata?: Record<string, unknown>;
  }): Promise<UserInventoryRecord> {
    const addQty = Math.floor(input.qty);
    if (addQty <= 0) {
      throw new Error('Item quantity must be positive');
    }

    const { data: existing, error: fetchErr } = await this.client
      .from('user_inventory')
      .select('*')
      .eq('user_id', input.userId)
      .eq('item_key', input.itemKey)
      .maybeSingle();

    if (fetchErr) {
      throw new Error(`Supabase user_inventory pre-read failed: ${fetchErr.message}`);
    }

    const nextQty = (existing?.qty ?? 0) + addQty;
    const nextMeta = input.metadata
      ? { ...(existing?.metadata ?? {}), ...input.metadata }
      : (existing?.metadata ?? {});

    const { data, error } = await this.client
      .from('user_inventory')
      .upsert(
        {
          user_id: input.userId,
          item_key: input.itemKey,
          qty: nextQty,
          metadata: nextMeta,
        },
        { onConflict: 'user_id,item_key' },
      )
      .select()
      .single();

    if (error || !data) {
      throw new Error(`Supabase user_inventory upsert failed: ${error?.message ?? 'no row'}`);
    }
    return mapInventoryRow(data);
  }

  async consumeItem(
    userId: string,
    itemKey: string,
    qty: number,
  ): Promise<UserInventoryRecord | null> {
    const takeQty = Math.floor(qty);
    if (takeQty <= 0) {
      throw new Error('Consume quantity must be positive');
    }

    const existing = await this.getItem(userId, itemKey);
    if (!existing || existing.qty < takeQty) {
      return null;
    }

    const { data, error } = await this.client
      .from('user_inventory')
      .update({ qty: existing.qty - takeQty })
      .eq('user_id', userId)
      .eq('item_key', itemKey)
      .gte('qty', takeQty)
      .select()
      .maybeSingle();

    if (error) {
      throw new Error(`Supabase user_inventory consume failed: ${error.message}`);
    }
    return data ? mapInventoryRow(data) : null;
  }
}

export class SupabaseAchievementRepository implements AchievementRepository {
  constructor(private readonly client: TypedSupabaseClient) {}

  async listByUser(userId: string): Promise<UserAchievementRecord[]> {
    const { data, error } = await this.client
      .from('user_achievements')
      .select('*')
      .eq('user_id', userId)
      .order('unlocked_at', { ascending: false });

    if (error) {
      throw new Error(`Supabase user_achievements list failed: ${error.message}`);
    }
    return (data ?? []).map(mapAchievementRow);
  }

  async unlock(
    userId: string,
    achievementKey: string,
    unlockedAtIso?: string,
  ): Promise<{ record: UserAchievementRecord; newlyUnlocked: boolean }> {
    const { data: existing, error: fetchErr } = await this.client
      .from('user_achievements')
      .select('*')
      .eq('user_id', userId)
      .eq('achievement_key', achievementKey)
      .maybeSingle();

    if (fetchErr) {
      throw new Error(`Supabase user_achievements check failed: ${fetchErr.message}`);
    }
    if (existing) {
      return { record: mapAchievementRow(existing), newlyUnlocked: false };
    }

    const { data, error } = await this.client
      .from('user_achievements')
      .insert({
        user_id: userId,
        achievement_key: achievementKey,
        unlocked_at: unlockedAtIso ?? new Date().toISOString(),
      })
      .select()
      .single();

    if (error || !data) {
      throw new Error(`Supabase user_achievements insert failed: ${error?.message ?? 'no row'}`);
    }
    return { record: mapAchievementRow(data), newlyUnlocked: true };
  }
}

export class SupabaseRpgRepository implements RpgRepository {
  constructor(private readonly client: TypedSupabaseClient) {}

  async getByUser(userId: string): Promise<RpgProfileRecord | null> {
    const { data, error } = await this.client
      .from('rpg_profiles')
      .select('*')
      .eq('user_id', userId)
      .maybeSingle();

    if (error) {
      throw new Error(`Supabase rpg_profiles get failed: ${error.message}`);
    }
    return data ? mapRpgRow(data) : null;
  }

  async createProfile(input: {
    userId: string;
    heroClass: RpgHeroClass;
    hp: number;
    maxHp: number;
    atk: number;
    def: number;
  }): Promise<RpgProfileRecord> {
    const now = new Date().toISOString();
    const { data, error } = await this.client
      .from('rpg_profiles')
      .insert({
        user_id: input.userId,
        hero_class: input.heroClass,
        hp: Math.max(0, input.hp),
        max_hp: Math.max(1, input.maxHp),
        atk: Math.max(1, input.atk),
        def: Math.max(0, input.def),
        rpg_level: 1,
        rpg_xp: 0,
        stamina: 100,
        wins: 0,
        losses: 0,
        last_action_at: null,
        last_stamina_regen_at: now,
      })
      .select()
      .single();

    if (error || !data) {
      throw new Error(`Supabase rpg_profiles create failed: ${error?.message ?? 'no row'}`);
    }
    return mapRpgRow(data);
  }

  async updateProfile(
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
  ): Promise<RpgProfileRecord | null> {
    const updatePayload: Database['public']['Tables']['rpg_profiles']['Update'] = {};
    if (patch.heroClass !== undefined) updatePayload.hero_class = patch.heroClass;
    if (patch.hp !== undefined) updatePayload.hp = patch.hp;
    if (patch.maxHp !== undefined) updatePayload.max_hp = patch.maxHp;
    if (patch.atk !== undefined) updatePayload.atk = patch.atk;
    if (patch.def !== undefined) updatePayload.def = patch.def;
    if (patch.rpgLevel !== undefined) updatePayload.rpg_level = patch.rpgLevel;
    if (patch.rpgXp !== undefined) updatePayload.rpg_xp = patch.rpgXp;
    if (patch.stamina !== undefined) updatePayload.stamina = patch.stamina;
    if (patch.wins !== undefined) updatePayload.wins = patch.wins;
    if (patch.losses !== undefined) updatePayload.losses = patch.losses;
    if (patch.lastActionAt !== undefined) updatePayload.last_action_at = patch.lastActionAt;
    if (patch.lastStaminaRegenAt !== undefined) {
      updatePayload.last_stamina_regen_at = patch.lastStaminaRegenAt;
    }

    const { data, error } = await this.client
      .from('rpg_profiles')
      .update(updatePayload)
      .eq('user_id', userId)
      .select()
      .maybeSingle();

    if (error) {
      throw new Error(`Supabase rpg_profiles update failed: ${error.message}`);
    }
    return data ? mapRpgRow(data) : null;
  }
}
