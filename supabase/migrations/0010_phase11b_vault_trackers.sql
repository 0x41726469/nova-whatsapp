-- Phase 11B: Personal Vault & Trackers (Habit Tracker, Expense & Budget, Journal, Clipboard, File Manager)
-- Idempotent migration safe to run on existing Phase 1-11A databases.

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

-- 1. Habit Tracker
CREATE TABLE IF NOT EXISTS public.user_habits (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  short_id TEXT NOT NULL,
  user_id UUID NOT NULL REFERENCES public.bot_users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  target_per_week INTEGER NOT NULL DEFAULT 7 CHECK (target_per_week >= 1 AND target_per_week <= 7),
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_user_habits_user_short_id
  ON public.user_habits (user_id, short_id);
CREATE INDEX IF NOT EXISTS idx_user_habits_user_active
  ON public.user_habits (user_id, is_active);

ALTER TABLE public.user_habits ENABLE ROW LEVEL SECURITY;

DROP TRIGGER IF EXISTS trg_user_habits_updated_at ON public.user_habits;
CREATE TRIGGER trg_user_habits_updated_at
  BEFORE UPDATE ON public.user_habits
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at_column();

CREATE TABLE IF NOT EXISTS public.user_habit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  habit_id UUID NOT NULL REFERENCES public.user_habits(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.bot_users(id) ON DELETE CASCADE,
  log_date DATE NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (habit_id, log_date)
);

CREATE INDEX IF NOT EXISTS idx_user_habit_logs_user_date
  ON public.user_habit_logs (user_id, log_date DESC);

ALTER TABLE public.user_habit_logs ENABLE ROW LEVEL SECURITY;

-- 2. Expense & Income Tracker
CREATE TABLE IF NOT EXISTS public.user_expenses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  short_id TEXT NOT NULL,
  user_id UUID NOT NULL REFERENCES public.bot_users(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('expense', 'income')),
  amount_idr BIGINT NOT NULL CHECK (amount_idr > 0),
  category TEXT NOT NULL,
  note TEXT NULL,
  tx_date DATE NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_user_expenses_user_short_id
  ON public.user_expenses (user_id, short_id);
CREATE INDEX IF NOT EXISTS idx_user_expenses_user_date
  ON public.user_expenses (user_id, tx_date DESC);

ALTER TABLE public.user_expenses ENABLE ROW LEVEL SECURITY;

DROP TRIGGER IF EXISTS trg_user_expenses_updated_at ON public.user_expenses;
CREATE TRIGGER trg_user_expenses_updated_at
  BEFORE UPDATE ON public.user_expenses
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at_column();

-- 3. User Budgets
CREATE TABLE IF NOT EXISTS public.user_budgets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.bot_users(id) ON DELETE CASCADE,
  category TEXT NOT NULL DEFAULT '__total__',
  monthly_limit_idr BIGINT NOT NULL CHECK (monthly_limit_idr > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, category)
);

ALTER TABLE public.user_budgets ENABLE ROW LEVEL SECURITY;

DROP TRIGGER IF EXISTS trg_user_budgets_updated_at ON public.user_budgets;
CREATE TRIGGER trg_user_budgets_updated_at
  BEFORE UPDATE ON public.user_budgets
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at_column();

-- 4. Personal Journal
CREATE TABLE IF NOT EXISTS public.user_journals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  short_id TEXT NOT NULL,
  user_id UUID NOT NULL REFERENCES public.bot_users(id) ON DELETE CASCADE,
  entry_date DATE NOT NULL,
  mood TEXT NULL,
  content TEXT NOT NULL,
  tags JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_user_journals_user_short_id
  ON public.user_journals (user_id, short_id);
CREATE INDEX IF NOT EXISTS idx_user_journals_user_date
  ON public.user_journals (user_id, entry_date DESC);

ALTER TABLE public.user_journals ENABLE ROW LEVEL SECURITY;

DROP TRIGGER IF EXISTS trg_user_journals_updated_at ON public.user_journals;
CREATE TRIGGER trg_user_journals_updated_at
  BEFORE UPDATE ON public.user_journals
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at_column();

-- 5. Clipboard
CREATE TABLE IF NOT EXISTS public.user_clips (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  short_id TEXT NOT NULL,
  user_id UUID NOT NULL REFERENCES public.bot_users(id) ON DELETE CASCADE,
  label TEXT NULL,
  content TEXT NOT NULL,
  is_pinned BOOLEAN NOT NULL DEFAULT false,
  expires_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_user_clips_user_short_id
  ON public.user_clips (user_id, short_id);
CREATE INDEX IF NOT EXISTS idx_user_clips_user_pinned_created
  ON public.user_clips (user_id, is_pinned DESC, created_at DESC);

ALTER TABLE public.user_clips ENABLE ROW LEVEL SECURITY;

DROP TRIGGER IF EXISTS trg_user_clips_updated_at ON public.user_clips;
CREATE TRIGGER trg_user_clips_updated_at
  BEFORE UPDATE ON public.user_clips
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at_column();

-- 6. File Manager Metadata (files stored locally under ./data/user-files/<userId>/<uuid>)
CREATE TABLE IF NOT EXISTS public.user_files (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  short_id TEXT NOT NULL,
  user_id UUID NOT NULL REFERENCES public.bot_users(id) ON DELETE CASCADE,
  display_name TEXT NOT NULL,
  storage_name TEXT NOT NULL UNIQUE,
  mime_type TEXT NOT NULL,
  size_bytes BIGINT NOT NULL CHECK (size_bytes >= 0),
  tag TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_user_files_user_short_id
  ON public.user_files (user_id, short_id);
CREATE INDEX IF NOT EXISTS idx_user_files_user_created
  ON public.user_files (user_id, created_at DESC);

ALTER TABLE public.user_files ENABLE ROW LEVEL SECURITY;

DROP TRIGGER IF EXISTS trg_user_files_updated_at ON public.user_files;
CREATE TRIGGER trg_user_files_updated_at
  BEFORE UPDATE ON public.user_files
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at_column();
