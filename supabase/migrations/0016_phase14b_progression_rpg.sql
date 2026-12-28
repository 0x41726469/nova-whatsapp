-- Phase 14B: Final Entertainment, Progression & RPG
-- Tables: user_xp, user_inventory, user_achievements, rpg_profiles
-- Idempotent migration with RLS enabled (service_role bypasses RLS).

CREATE OR REPLACE FUNCTION public.update_updated_at_column()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;

-- 1. user_xp: Global XP & Leveling across bot commands
CREATE TABLE IF NOT EXISTS public.user_xp (
  user_id UUID PRIMARY KEY REFERENCES public.bot_users(id) ON DELETE CASCADE,
  xp BIGINT NOT NULL DEFAULT 0 CHECK (xp >= 0),
  level INTEGER NOT NULL DEFAULT 1 CHECK (level >= 1),
  total_commands INTEGER NOT NULL DEFAULT 0 CHECK (total_commands >= 0),
  last_xp_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_user_xp_leaderboard
  ON public.user_xp (xp DESC, updated_at ASC);

DROP TRIGGER IF EXISTS trg_user_xp_updated_at ON public.user_xp;
CREATE TRIGGER trg_user_xp_updated_at
  BEFORE UPDATE ON public.user_xp
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at_column();

ALTER TABLE public.user_xp ENABLE ROW LEVEL SECURITY;

-- 2. user_inventory: Item ownership & quantities per user
CREATE TABLE IF NOT EXISTS public.user_inventory (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.bot_users(id) ON DELETE CASCADE,
  item_key TEXT NOT NULL,
  qty INTEGER NOT NULL DEFAULT 0 CHECK (qty >= 0),
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_user_inventory_user_item UNIQUE (user_id, item_key)
);

CREATE INDEX IF NOT EXISTS idx_user_inventory_user_id
  ON public.user_inventory (user_id, qty DESC);

DROP TRIGGER IF EXISTS trg_user_inventory_updated_at ON public.user_inventory;
CREATE TRIGGER trg_user_inventory_updated_at
  BEFORE UPDATE ON public.user_inventory
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at_column();

ALTER TABLE public.user_inventory ENABLE ROW LEVEL SECURITY;

-- 3. user_achievements: Unlocked achievement badges per user
CREATE TABLE IF NOT EXISTS public.user_achievements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.bot_users(id) ON DELETE CASCADE,
  achievement_key TEXT NOT NULL,
  unlocked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_user_achievements_user_key UNIQUE (user_id, achievement_key)
);

CREATE INDEX IF NOT EXISTS idx_user_achievements_user_id
  ON public.user_achievements (user_id, unlocked_at DESC);

DROP TRIGGER IF EXISTS trg_user_achievements_updated_at ON public.user_achievements;
CREATE TRIGGER trg_user_achievements_updated_at
  BEFORE UPDATE ON public.user_achievements
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at_column();

ALTER TABLE public.user_achievements ENABLE ROW LEVEL SECURITY;

-- 4. rpg_profiles: Text RPG character stats & stamina
CREATE TABLE IF NOT EXISTS public.rpg_profiles (
  user_id UUID PRIMARY KEY REFERENCES public.bot_users(id) ON DELETE CASCADE,
  hero_class TEXT NOT NULL CHECK (hero_class IN ('warrior', 'mage', 'rogue')),
  hp INTEGER NOT NULL CHECK (hp >= 0),
  max_hp INTEGER NOT NULL CHECK (max_hp >= 1),
  atk INTEGER NOT NULL CHECK (atk >= 1),
  def INTEGER NOT NULL CHECK (def >= 0),
  rpg_level INTEGER NOT NULL DEFAULT 1 CHECK (rpg_level >= 1),
  rpg_xp BIGINT NOT NULL DEFAULT 0 CHECK (rpg_xp >= 0),
  stamina INTEGER NOT NULL DEFAULT 100 CHECK (stamina >= 0 AND stamina <= 100),
  wins INTEGER NOT NULL DEFAULT 0 CHECK (wins >= 0),
  losses INTEGER NOT NULL DEFAULT 0 CHECK (losses >= 0),
  last_action_at TIMESTAMPTZ NULL,
  last_stamina_regen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_rpg_profiles_level
  ON public.rpg_profiles (rpg_level DESC, rpg_xp DESC);

DROP TRIGGER IF EXISTS trg_rpg_profiles_updated_at ON public.rpg_profiles;
CREATE TRIGGER trg_rpg_profiles_updated_at
  BEFORE UPDATE ON public.rpg_profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at_column();

ALTER TABLE public.rpg_profiles ENABLE ROW LEVEL SECURITY;
