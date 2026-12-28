import { randomInt } from 'node:crypto';
import type {
  AchievementRepository,
  InventoryRepository,
  ProgressionRepository,
  RpgHeroClass,
  RpgProfileRecord,
  RpgRepository,
  UserXpRecord,
  WalletRepository,
} from './repositories.js';
import { BoundedCache } from '../utils/bounded-cache.js';

export interface CatalogItemDef {
  key: string;
  name: string;
  emoji: string;
  description: string;
  price: number;
  consumable: boolean;
  healHp?: number;
  restoreStamina?: number;
  bonusAtk?: number;
  bonusDef?: number;
  sellValue: number;
}

export const ITEM_CATALOG: Record<string, CatalogItemDef> = {
  potion: {
    key: 'potion',
    name: 'Health Potion',
    emoji: '🧪',
    description: 'Memulihkan +45 HP saat berpetualang.',
    price: 30,
    consumable: true,
    healHp: 45,
    sellValue: 12,
  },
  stamina_drink: {
    key: 'stamina_drink',
    name: 'Energy Elixir',
    emoji: '⚡',
    description: 'Memulihkan +40 Stamina RPG.',
    price: 35,
    consumable: true,
    restoreStamina: 40,
    sellValue: 15,
  },
  iron_blade: {
    key: 'iron_blade',
    name: 'Iron Blade',
    emoji: '⚔️',
    description: 'Meningkatkan +3 ATK permanen pada karakter RPG.',
    price: 120,
    consumable: true,
    bonusAtk: 3,
    sellValue: 50,
  },
  oak_shield: {
    key: 'oak_shield',
    name: 'Oak Shield',
    emoji: '🛡️',
    description: 'Meningkatkan +3 DEF permanen pada karakter RPG.',
    price: 120,
    consumable: true,
    bonusDef: 3,
    sellValue: 50,
  },
  slime_gel: {
    key: 'slime_gel',
    name: 'Slime Gel',
    emoji: '🟢',
    description: 'Loot monster yang bisa dijual untuk token.',
    price: 0,
    consumable: false,
    sellValue: 15,
  },
  wolf_fang: {
    key: 'wolf_fang',
    name: 'Wolf Fang',
    emoji: '🐺',
    description: 'Taring serigala langka yang bisa dijual untuk token.',
    price: 0,
    consumable: false,
    sellValue: 30,
  },
  dragon_scale: {
    key: 'dragon_scale',
    name: 'Dragon Scale',
    emoji: '🐉',
    description: 'Sisik naga epik bernilai jual tinggi.',
    price: 0,
    consumable: false,
    sellValue: 85,
  },
};

export interface AchievementDef {
  key: string;
  title: string;
  emoji: string;
  description: string;
  rewardTokens: number;
}

export const ACHIEVEMENT_CATALOG: Record<string, AchievementDef> = {
  first_command: {
    key: 'first_command',
    title: 'First Steps',
    emoji: '🌱',
    description: 'Menjalankan perintah pertama di NOVA.',
    rewardTokens: 15,
  },
  level_5: {
    key: 'level_5',
    title: 'Rising Explorer',
    emoji: '⭐',
    description: 'Mencapai Global Level 5.',
    rewardTokens: 50,
  },
  rpg_starter: {
    key: 'rpg_starter',
    title: 'Hero Awakened',
    emoji: '🗡️',
    description: 'Membuat karakter RPG pertama.',
    rewardTokens: 25,
  },
  rpg_first_win: {
    key: 'rpg_first_win',
    title: 'Monster Slayer',
    emoji: '🏆',
    description: 'Memenangkan pertarungan RPG pertama.',
    rewardTokens: 30,
  },
  rpg_veteran: {
    key: 'rpg_veteran',
    title: 'Arena Veteran',
    emoji: '👑',
    description: 'Meraih 10 kemenangan di RPG.',
    rewardTokens: 100,
  },
  ttt_winner: {
    key: 'ttt_winner',
    title: 'Tactician',
    emoji: '❌',
    description: 'Memenangkan game Tic-Tac-Toe.',
    rewardTokens: 20,
  },
  collector_3: {
    key: 'collector_3',
    title: 'Quartermaster',
    emoji: '🎒',
    description: 'Mengumpulkan minimal 3 jenis item di inventory.',
    rewardTokens: 35,
  },
};

export const RPG_CLASS_BASE_STATS: Record<
  RpgHeroClass,
  { label: string; emoji: string; hp: number; atk: number; def: number }
> = {
  warrior: { label: 'Warrior', emoji: '🛡️', hp: 130, atk: 16, def: 12 },
  mage: { label: 'Mage', emoji: '🔮', hp: 95, atk: 22, def: 7 },
  rogue: { label: 'Rogue', emoji: '🗡️', hp: 110, atk: 19, def: 9 },
};

const PASSIVE_XP_COOLDOWN_MS = 45_000;
const STAMINA_REGEN_MS = 3 * 60_000; // +1 stamina every 3 minutes
const HUNT_COOLDOWN_MS = 15_000;
const HUNT_STAMINA_COST = 15;

export function calculateLevelFromXp(xp: number): number {
  const safeXp = Math.max(0, Math.floor(xp));
  return Math.floor(Math.sqrt(safeXp / 100)) + 1;
}

export function xpRequiredForLevel(level: number): number {
  const safeLevel = Math.max(1, Math.floor(level));
  return (safeLevel - 1) ** 2 * 100;
}

interface MonsterDef {
  name: string;
  minLevel: number;
  hp: number;
  atk: number;
  def: number;
  xpReward: number;
  tokenReward: number;
  dropItem: string;
  dropChancePct: number;
}

const MONSTERS: readonly MonsterDef[] = [
  {
    name: 'Green Slime',
    minLevel: 1,
    hp: 45,
    atk: 9,
    def: 3,
    xpReward: 25,
    tokenReward: 12,
    dropItem: 'slime_gel',
    dropChancePct: 55,
  },
  {
    name: 'Shadow Wolf',
    minLevel: 2,
    hp: 75,
    atk: 14,
    def: 6,
    xpReward: 45,
    tokenReward: 22,
    dropItem: 'wolf_fang',
    dropChancePct: 45,
  },
  {
    name: 'Obsidian Drake',
    minLevel: 4,
    hp: 125,
    atk: 21,
    def: 10,
    xpReward: 85,
    tokenReward: 45,
    dropItem: 'dragon_scale',
    dropChancePct: 35,
  },
];

export class UserLockManager {
  private readonly locks = new Map<string, Promise<unknown>>();

  async runExclusive<T>(userId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(userId) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chained = prev.then(() => next, () => next);
    this.locks.set(userId, chained);

    await prev.catch(() => undefined);
    try {
      return await fn();
    } finally {
      release();
      if (this.locks.get(userId) === chained) {
        this.locks.delete(userId);
      }
    }
  }
}

export class ProgressionService {
  private readonly lastXpAwards = new BoundedCache<string, number>(1_000);
  readonly userLocks = new UserLockManager();

  constructor(
    private readonly progressionRepo: ProgressionRepository,
    private readonly inventoryRepo: InventoryRepository,
    private readonly achievementRepo: AchievementRepository,
    private readonly rpgRepo: RpgRepository,
    private readonly walletRepo?: WalletRepository,
  ) {}

  async awardPassiveCommandXp(userId: string, nowMs = Date.now()): Promise<{
    awarded: boolean;
    record: UserXpRecord;
    leveledUp: boolean;
  }> {
    return this.userLocks.runExclusive(userId, async () => {
      const last = this.lastXpAwards.get(userId) ?? 0;
      const existing = await this.progressionRepo.getByUser(userId);
      const dbLast = existing?.lastXpAt ? Date.parse(existing.lastXpAt) : 0;
      const effectiveLast = Math.max(last, Number.isFinite(dbLast) ? dbLast : 0);

      const canAwardXp = nowMs - effectiveLast >= PASSIVE_XP_COOLDOWN_MS;
      const deltaXp = canAwardXp ? randomInt(10, 21) : 0;
      const currentXp = existing?.xp ?? 0;
      const oldLevel = existing?.level ?? 1;
      const newLevel = calculateLevelFromXp(currentXp + deltaXp);

      if (canAwardXp) {
        this.lastXpAwards.set(userId, nowMs);
      }

      const updated = await this.progressionRepo.addXp({
        userId,
        deltaXp,
        newLevel,
        incrementCommands: true,
        awardedAtIso: new Date(nowMs).toISOString(),
      });

      await this.tryUnlockAchievement(userId, 'first_command');
      if (updated.level >= 5) {
        await this.tryUnlockAchievement(userId, 'level_5');
      }

      return {
        awarded: canAwardXp,
        record: updated,
        leveledUp: newLevel > oldLevel,
      };
    });
  }

  async tryUnlockAchievement(userId: string, achievementKey: string): Promise<AchievementDef | null> {
    const def = ACHIEVEMENT_CATALOG[achievementKey];
    if (!def) return null;

    const { newlyUnlocked } = await this.achievementRepo.unlock(userId, achievementKey);
    if (!newlyUnlocked) return null;

    if (this.walletRepo && def.rewardTokens > 0) {
      await this.walletRepo
        .transact({
          userId,
          amount: def.rewardTokens,
          txType: 'reward',
          reason: `achievement:${achievementKey}`,
        })
        .catch(() => undefined);
    }
    return def;
  }

  computeCurrentStamina(profile: RpgProfileRecord, nowMs = Date.now()): {
    stamina: number;
    regenerated: boolean;
    lastRegenIso: string;
  } {
    if (profile.stamina >= 100) {
      return {
        stamina: 100,
        regenerated: false,
        lastRegenIso: profile.lastStaminaRegenAt,
      };
    }
    const lastMs = Date.parse(profile.lastStaminaRegenAt);
    if (!Number.isFinite(lastMs) || nowMs <= lastMs) {
      return {
        stamina: profile.stamina,
        regenerated: false,
        lastRegenIso: profile.lastStaminaRegenAt,
      };
    }
    const gained = Math.floor((nowMs - lastMs) / STAMINA_REGEN_MS);
    if (gained <= 0) {
      return {
        stamina: profile.stamina,
        regenerated: false,
        lastRegenIso: profile.lastStaminaRegenAt,
      };
    }
    const nextStamina = Math.min(100, profile.stamina + gained);
    const consumedMs = gained * STAMINA_REGEN_MS;
    const nextRegenIso = new Date(lastMs + consumedMs).toISOString();
    return {
      stamina: nextStamina,
      regenerated: true,
      lastRegenIso: nextStamina >= 100 ? new Date(nowMs).toISOString() : nextRegenIso,
    };
  }

  async getOrSyncRpgProfile(userId: string, nowMs = Date.now()): Promise<RpgProfileRecord | null> {
    const profile = await this.rpgRepo.getByUser(userId);
    if (!profile) return null;
    const regen = this.computeCurrentStamina(profile, nowMs);
    if (!regen.regenerated) return profile;
    return (
      (await this.rpgRepo.updateProfile(userId, {
        stamina: regen.stamina,
        lastStaminaRegenAt: regen.lastRegenIso,
      })) ?? profile
    );
  }

  async startRpgHero(
    userId: string,
    heroClass: RpgHeroClass,
  ): Promise<{ ok: true; profile: RpgProfileRecord; unlocked: AchievementDef | null } | { ok: false; reason: string }> {
    return this.userLocks.runExclusive(userId, async () => {
      const existing = await this.rpgRepo.getByUser(userId);
      if (existing) {
        return {
          ok: false,
          reason: `Kamu sudah memiliki hero *${RPG_CLASS_BASE_STATS[existing.heroClass].label}* Lv.${existing.rpgLevel}.`,
        };
      }
      const base = RPG_CLASS_BASE_STATS[heroClass];
      const profile = await this.rpgRepo.createProfile({
        userId,
        heroClass,
        hp: base.hp,
        maxHp: base.hp,
        atk: base.atk,
        def: base.def,
      });
      await this.inventoryRepo.addItem({ userId, itemKey: 'potion', qty: 2 });
      const unlocked = await this.tryUnlockAchievement(userId, 'rpg_starter');
      return { ok: true, profile, unlocked };
    });
  }

  async huntMonster(
    userId: string,
    nowMs = Date.now(),
  ): Promise<
    | {
        ok: true;
        won: boolean;
        monsterName: string;
        damageDealt: number;
        damageTaken: number;
        xpGained: number;
        tokensGained: number;
        droppedItem: CatalogItemDef | null;
        leveledUp: boolean;
        unlocked: AchievementDef[];
        profile: RpgProfileRecord;
      }
    | { ok: false; reason: string }
  > {
    return this.userLocks.runExclusive(userId, async () => {
      const profile = await this.getOrSyncRpgProfile(userId, nowMs);
      if (!profile) {
        return {
          ok: false,
          reason: 'Kamu belum punya hero RPG. Mulai dengan `!rpg start warrior|mage|rogue`.',
        };
      }

      if (profile.lastActionAt) {
        const elapsed = nowMs - Date.parse(profile.lastActionAt);
        if (Number.isFinite(elapsed) && elapsed < HUNT_COOLDOWN_MS) {
          const waitSec = Math.ceil((HUNT_COOLDOWN_MS - elapsed) / 1000);
          return { ok: false, reason: `Cooldown RPG: tunggu ${waitSec} detik lagi.` };
        }
      }

      if (profile.hp <= 0) {
        return {
          ok: false,
          reason: 'HP kamu 0! Pulihkan dulu dengan `!rpg heal` atau `!rpg use potion`.',
        };
      }

      if (profile.stamina < HUNT_STAMINA_COST) {
        return {
          ok: false,
          reason: `Stamina tidak cukup (${profile.stamina}/100, butuh ${HUNT_STAMINA_COST}). Tunggu regen atau pakai \`!rpg use stamina_drink\`.`,
        };
      }

      const eligible = MONSTERS.filter((m) => m.minLevel <= profile.rpgLevel);
      const monster = eligible[randomInt(0, eligible.length)] ?? MONSTERS[0]!;

      let heroHp = profile.hp;
      let monsterHp = monster.hp;
      let totalDealt = 0;
      let totalTaken = 0;

      for (let round = 0; round < 6 && heroHp > 0 && monsterHp > 0; round++) {
        const crit = randomInt(0, 100) < 20 ? 1.5 : 1;
        const heroDmg = Math.max(
          2,
          Math.round((profile.atk + randomInt(-2, 5) - monster.def * 0.5) * crit),
        );
        monsterHp = Math.max(0, monsterHp - heroDmg);
        totalDealt += heroDmg;

        if (monsterHp <= 0) break;

        const monsterDmg = Math.max(
          1,
          Math.round(monster.atk + randomInt(-2, 4) - profile.def * 0.6),
        );
        heroHp = Math.max(0, heroHp - monsterDmg);
        totalTaken += monsterDmg;
      }

      const won = monsterHp <= 0;
      const nextStamina = Math.max(0, profile.stamina - HUNT_STAMINA_COST);
      const unlocked: AchievementDef[] = [];
      let xpGained = 0;
      let tokensGained = 0;
      let droppedItem: CatalogItemDef | null = null;
      let nextXp = profile.rpgXp;
      let nextLevel = profile.rpgLevel;
      let nextMaxHp = profile.maxHp;
      let nextAtk = profile.atk;
      let nextDef = profile.def;
      let leveledUp = false;

      if (won) {
        xpGained = monster.xpReward;
        tokensGained = monster.tokenReward;
        nextXp += xpGained;

        const computedLevel = calculateLevelFromXp(nextXp);
        if (computedLevel > profile.rpgLevel) {
          leveledUp = true;
          const diff = computedLevel - profile.rpgLevel;
          nextLevel = computedLevel;
          nextMaxHp += diff * 12;
          nextAtk += diff * 3;
          nextDef += diff * 2;
          heroHp = Math.min(nextMaxHp, heroHp + 20);
        }

        if (this.walletRepo && tokensGained > 0) {
          await this.walletRepo
            .transact({
              userId,
              amount: tokensGained,
              txType: 'reward',
              reason: `rpg:hunt:${monster.name}`,
            })
            .catch(() => undefined);
        }

        if (randomInt(0, 100) < monster.dropChancePct) {
          const itemDef = ITEM_CATALOG[monster.dropItem];
          if (itemDef) {
            await this.inventoryRepo.addItem({ userId, itemKey: itemDef.key, qty: 1 });
            droppedItem = itemDef;
          }
        }
      } else {
        // Knocked out to 1 HP if survived 6 rounds with > 0, else 0 HP
        xpGained = 5;
        nextXp += xpGained;
      }

      const updated =
        (await this.rpgRepo.updateProfile(userId, {
          hp: heroHp,
          maxHp: nextMaxHp,
          atk: nextAtk,
          def: nextDef,
          rpgLevel: nextLevel,
          rpgXp: nextXp,
          stamina: nextStamina,
          wins: profile.wins + (won ? 1 : 0),
          losses: profile.losses + (won ? 0 : 1),
          lastActionAt: new Date(nowMs).toISOString(),
          lastStaminaRegenAt:
            profile.stamina === 100 ? new Date(nowMs).toISOString() : profile.lastStaminaRegenAt,
        })) ?? profile;

      if (won) {
        const ach1 = await this.tryUnlockAchievement(userId, 'rpg_first_win');
        if (ach1) unlocked.push(ach1);
        if (updated.wins >= 10) {
          const ach10 = await this.tryUnlockAchievement(userId, 'rpg_veteran');
          if (ach10) unlocked.push(ach10);
        }
      }

      const inv = await this.inventoryRepo.listByUser(userId);
      if (inv.length >= 3) {
        const achCol = await this.tryUnlockAchievement(userId, 'collector_3');
        if (achCol) unlocked.push(achCol);
      }

      return {
        ok: true,
        won,
        monsterName: monster.name,
        damageDealt: totalDealt,
        damageTaken: totalTaken,
        xpGained,
        tokensGained,
        droppedItem,
        leveledUp,
        unlocked,
        profile: updated,
      };
    });
  }

  async healHero(
    userId: string,
    nowMs = Date.now(),
  ): Promise<{ ok: true; message: string; profile: RpgProfileRecord } | { ok: false; reason: string }> {
    return this.userLocks.runExclusive(userId, async () => {
      const profile = await this.getOrSyncRpgProfile(userId, nowMs);
      if (!profile) {
        return {
          ok: false,
          reason: 'Kamu belum punya hero RPG. Mulai dengan `!rpg start warrior|mage|rogue`.',
        };
      }
      if (profile.hp >= profile.maxHp) {
        return { ok: false, reason: `HP kamu sudah penuh (${profile.hp}/${profile.maxHp}).` };
      }

      // Try consuming a potion first; otherwise rest at inn for 15 tokens.
      const consumed = await this.inventoryRepo.consumeItem(userId, 'potion', 1);
      if (consumed) {
        const nextHp = Math.min(profile.maxHp, profile.hp + (ITEM_CATALOG.potion?.healHp ?? 45));
        const updated = (await this.rpgRepo.updateProfile(userId, { hp: nextHp })) ?? profile;
        return {
          ok: true,
          message: `Memakai 1x 🧪 Health Potion! HP pulih menjadi *${updated.hp}/${updated.maxHp}*.`,
          profile: updated,
        };
      }

      if (!this.walletRepo) {
        return { ok: false, reason: 'Tidak punya potion dan wallet belum tersedia.' };
      }

      const innCost = 15;
      try {
        await this.walletRepo.transact({
          userId,
          amount: -innCost,
          txType: 'debit',
          reason: 'rpg:inn_heal',
        });
      } catch {
        return {
          ok: false,
          reason: `Potion habis & saldo token tidak cukup untuk menginap di Inn (${innCost} token).`,
        };
      }

      const updated = (await this.rpgRepo.updateProfile(userId, { hp: profile.maxHp })) ?? profile;
      return {
        ok: true,
        message: `Beristirahat di Inn (-${innCost} token). HP penuh kembali: *${updated.hp}/${updated.maxHp}*.`,
        profile: updated,
      };
    });
  }

  async buyItem(
    userId: string,
    rawItemKey: string,
    rawQty = 1,
  ): Promise<{ ok: true; message: string } | { ok: false; reason: string }> {
    const itemKey = rawItemKey.trim().toLowerCase();
    const def = ITEM_CATALOG[itemKey];
    if (!def || def.price <= 0) {
      return { ok: false, reason: `Item \`${rawItemKey}\` tidak dijual di shop.` };
    }
    const qty = Math.floor(rawQty);
    if (!Number.isInteger(qty) || qty < 1 || qty > 20) {
      return { ok: false, reason: 'Jumlah pembelian harus antara 1 sampai 20.' };
    }
    const walletRepo = this.walletRepo;
    if (!walletRepo) {
      return { ok: false, reason: 'Wallet belum tersedia.' };
    }

    const totalCost = def.price * qty;
    return this.userLocks.runExclusive(userId, async () => {
      try {
        await walletRepo.transact({
          userId,
          amount: -totalCost,
          txType: 'debit',
          reason: `rpg:buy:${itemKey}x${qty}`,
        });
      } catch {
        return { ok: false, reason: `Saldo token tidak cukup (butuh ${totalCost} token).` };
      }

      try {
        await this.inventoryRepo.addItem({ userId, itemKey, qty });
      } catch (err) {
        // Refund on inventory failure
        await walletRepo
          .transact({
            userId,
            amount: totalCost,
            txType: 'refund',
            reason: `rpg:refund:${itemKey}`,
          })
          .catch(() => undefined);
        throw err;
      }

      const inv = await this.inventoryRepo.listByUser(userId);
      if (inv.length >= 3) {
        await this.tryUnlockAchievement(userId, 'collector_3');
      }

      return {
        ok: true,
        message: `Berhasil membeli *${qty}x ${def.emoji} ${def.name}* seharga *${totalCost} token*.`,
      };
    });
  }

  async useItem(
    userId: string,
    rawItemKey: string,
    nowMs = Date.now(),
  ): Promise<{ ok: true; message: string } | { ok: false; reason: string }> {
    const itemKey = rawItemKey.trim().toLowerCase();
    const def = ITEM_CATALOG[itemKey];
    if (!def) {
      return { ok: false, reason: `Item \`${rawItemKey}\` tidak dikenal.` };
    }
    if (!def.consumable) {
      return {
        ok: false,
        reason: `${def.emoji} *${def.name}* bukan item konsumsi. Gunakan \`!rpg sell ${def.key}\` untuk menjualnya.`,
      };
    }

    return this.userLocks.runExclusive(userId, async () => {
      const profile = await this.getOrSyncRpgProfile(userId, nowMs);
      if (!profile) {
        return { ok: false, reason: 'Buat hero RPG dulu dengan `!rpg start warrior|mage|rogue`.' };
      }

      const consumed = await this.inventoryRepo.consumeItem(userId, itemKey, 1);
      if (!consumed) {
        return { ok: false, reason: `Kamu tidak memiliki ${def.emoji} *${def.name}* di inventory.` };
      }

      const patch: Partial<RpgProfileRecord> = {};
      const effects: string[] = [];

      if (def.healHp) {
        patch.hp = Math.min(profile.maxHp, profile.hp + def.healHp);
        effects.push(`HP -> ${patch.hp}/${profile.maxHp}`);
      }
      if (def.restoreStamina) {
        patch.stamina = Math.min(100, profile.stamina + def.restoreStamina);
        effects.push(`Stamina -> ${patch.stamina}/100`);
      }
      if (def.bonusAtk) {
        patch.atk = profile.atk + def.bonusAtk;
        effects.push(`ATK +${def.bonusAtk} (${patch.atk})`);
      }
      if (def.bonusDef) {
        patch.def = profile.def + def.bonusDef;
        effects.push(`DEF +${def.bonusDef} (${patch.def})`);
      }

      await this.rpgRepo.updateProfile(userId, patch);
      return {
        ok: true,
        message: `Menggunakan 1x ${def.emoji} *${def.name}*: ${effects.join(', ')}.`,
      };
    });
  }

  async sellItem(
    userId: string,
    rawItemKey: string,
    rawQty = 1,
  ): Promise<{ ok: true; message: string } | { ok: false; reason: string }> {
    const itemKey = rawItemKey.trim().toLowerCase();
    const def = ITEM_CATALOG[itemKey];
    if (!def || def.sellValue <= 0) {
      return { ok: false, reason: `Item \`${rawItemKey}\` tidak bisa dijual.` };
    }
    const qty = Math.floor(rawQty);
    if (!Number.isInteger(qty) || qty < 1 || qty > 50) {
      return { ok: false, reason: 'Jumlah jual harus antara 1 sampai 50.' };
    }
    if (!this.walletRepo) {
      return { ok: false, reason: 'Wallet belum tersedia.' };
    }

    return this.userLocks.runExclusive(userId, async () => {
      const consumed = await this.inventoryRepo.consumeItem(userId, itemKey, qty);
      if (!consumed) {
        return { ok: false, reason: `Stok ${def.emoji} *${def.name}* tidak cukup.` };
      }
      const gained = def.sellValue * qty;
      await this.walletRepo!.transact({
        userId,
        amount: gained,
        txType: 'reward',
        reason: `rpg:sell:${itemKey}x${qty}`,
      });
      return {
        ok: true,
        message: `Menjual *${qty}x ${def.emoji} ${def.name}* dan mendapat *+${gained} token*.`,
      };
    });
  }
}
