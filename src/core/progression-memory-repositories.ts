import { randomUUID } from 'node:crypto';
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
} from './repositories.js';

export class InMemoryProgressionRepository implements ProgressionRepository {
  private readonly records = new Map<string, UserXpRecord>();

  async getByUser(userId: string): Promise<UserXpRecord | null> {
    const existing = this.records.get(userId);
    return existing ? { ...existing } : null;
  }

  async addXp(input: {
    userId: string;
    deltaXp: number;
    newLevel: number;
    incrementCommands?: boolean;
    awardedAtIso?: string;
  }): Promise<UserXpRecord> {
    const now = input.awardedAtIso ?? new Date().toISOString();
    const current = this.records.get(input.userId);
    const nextXp = Math.max(0, (current?.xp ?? 0) + Math.max(0, Math.floor(input.deltaXp)));
    const nextLevel = Math.max(1, Math.floor(input.newLevel));
    const nextCommands =
      (current?.totalCommands ?? 0) + (input.incrementCommands === false ? 0 : 1);

    const record: UserXpRecord = {
      userId: input.userId,
      xp: nextXp,
      level: nextLevel,
      totalCommands: nextCommands,
      lastXpAt: input.deltaXp > 0 ? now : (current?.lastXpAt ?? null),
      createdAt: current?.createdAt ?? now,
      updatedAt: now,
    };
    this.records.set(input.userId, record);
    return { ...record };
  }

  async getLeaderboard(limit = 10): Promise<UserXpRecord[]> {
    return Array.from(this.records.values())
      .sort((a, b) => b.xp - a.xp || a.updatedAt.localeCompare(b.updatedAt))
      .slice(0, Math.max(1, Math.min(25, limit)))
      .map((item) => ({ ...item }));
  }
}

export class InMemoryInventoryRepository implements InventoryRepository {
  private readonly items = new Map<string, UserInventoryRecord>();

  private key(userId: string, itemKey: string): string {
    return `${userId}::${itemKey}`;
  }

  async listByUser(userId: string): Promise<UserInventoryRecord[]> {
    return Array.from(this.items.values())
      .filter((item) => item.userId === userId && item.qty > 0)
      .sort((a, b) => b.qty - a.qty || a.itemKey.localeCompare(b.itemKey))
      .map((item) => ({ ...item, metadata: { ...item.metadata } }));
  }

  async getItem(userId: string, itemKey: string): Promise<UserInventoryRecord | null> {
    const item = this.items.get(this.key(userId, itemKey));
    if (!item || item.qty <= 0) {
      return null;
    }
    return { ...item, metadata: { ...item.metadata } };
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
    const now = new Date().toISOString();
    const composite = this.key(input.userId, input.itemKey);
    const existing = this.items.get(composite);

    const record: UserInventoryRecord = existing
      ? {
          ...existing,
          qty: existing.qty + addQty,
          metadata: input.metadata ? { ...existing.metadata, ...input.metadata } : existing.metadata,
          updatedAt: now,
        }
      : {
          id: randomUUID(),
          userId: input.userId,
          itemKey: input.itemKey,
          qty: addQty,
          metadata: input.metadata ? { ...input.metadata } : {},
          createdAt: now,
          updatedAt: now,
        };
    this.items.set(composite, record);
    return { ...record, metadata: { ...record.metadata } };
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
    const composite = this.key(userId, itemKey);
    const existing = this.items.get(composite);
    if (!existing || existing.qty < takeQty) {
      return null;
    }
    const now = new Date().toISOString();
    const updated: UserInventoryRecord = {
      ...existing,
      qty: existing.qty - takeQty,
      updatedAt: now,
    };
    this.items.set(composite, updated);
    return { ...updated, metadata: { ...updated.metadata } };
  }
}

export class InMemoryAchievementRepository implements AchievementRepository {
  private readonly records = new Map<string, UserAchievementRecord>();

  private key(userId: string, achievementKey: string): string {
    return `${userId}::${achievementKey}`;
  }

  async listByUser(userId: string): Promise<UserAchievementRecord[]> {
    return Array.from(this.records.values())
      .filter((item) => item.userId === userId)
      .sort((a, b) => b.unlockedAt.localeCompare(a.unlockedAt))
      .map((item) => ({ ...item }));
  }

  async unlock(
    userId: string,
    achievementKey: string,
    unlockedAtIso?: string,
  ): Promise<{ record: UserAchievementRecord; newlyUnlocked: boolean }> {
    const composite = this.key(userId, achievementKey);
    const existing = this.records.get(composite);
    if (existing) {
      return { record: { ...existing }, newlyUnlocked: false };
    }
    const record: UserAchievementRecord = {
      id: randomUUID(),
      userId,
      achievementKey,
      unlockedAt: unlockedAtIso ?? new Date().toISOString(),
    };
    this.records.set(composite, record);
    return { record: { ...record }, newlyUnlocked: true };
  }
}

export class InMemoryRpgRepository implements RpgRepository {
  private readonly profiles = new Map<string, RpgProfileRecord>();

  async getByUser(userId: string): Promise<RpgProfileRecord | null> {
    const found = this.profiles.get(userId);
    return found ? { ...found } : null;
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
    const record: RpgProfileRecord = {
      userId: input.userId,
      heroClass: input.heroClass,
      hp: Math.max(0, input.hp),
      maxHp: Math.max(1, input.maxHp),
      atk: Math.max(1, input.atk),
      def: Math.max(0, input.def),
      rpgLevel: 1,
      rpgXp: 0,
      stamina: 100,
      wins: 0,
      losses: 0,
      lastActionAt: null,
      lastStaminaRegenAt: now,
      createdAt: now,
      updatedAt: now,
    };
    this.profiles.set(input.userId, record);
    return { ...record };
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
    const existing = this.profiles.get(userId);
    if (!existing) {
      return null;
    }
    const updated: RpgProfileRecord = {
      ...existing,
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    this.profiles.set(userId, updated);
    return { ...updated };
  }
}
