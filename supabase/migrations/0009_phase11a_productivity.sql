-- Phase 11A: Productivity Core (Recurring Reminders, To-Do, Notes, Countdowns, Pomodoro, Daily Briefing, Bookmarks)
-- Idempotent migration safe to run on existing Phase 1-10B databases.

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

-- Extend scheduled_tasks for recurring reminders
ALTER TABLE public.scheduled_tasks
  ADD COLUMN IF NOT EXISTS recurrence_rule TEXT NULL,
  ADD COLUMN IF NOT EXISTS is_paused BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS last_run_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS parent_id UUID NULL REFERENCES public.scheduled_tasks(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_scheduled_tasks_user_recurrence
  ON public.scheduled_tasks (user_id, status, is_paused)
  WHERE recurrence_rule IS NOT NULL;

-- 1. User To-Dos
CREATE TABLE IF NOT EXISTS public.user_todos (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  short_id TEXT NOT NULL,
  user_id UUID NOT NULL REFERENCES public.bot_users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'general',
  priority TEXT NOT NULL DEFAULT 'medium' CHECK (priority IN ('low', 'medium', 'high')),
  due_at TIMESTAMPTZ NULL,
  is_done BOOLEAN NOT NULL DEFAULT false,
  done_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_user_todos_user_short_id
  ON public.user_todos (user_id, short_id);
CREATE INDEX IF NOT EXISTS idx_user_todos_user_done_due
  ON public.user_todos (user_id, is_done, due_at);

ALTER TABLE public.user_todos ENABLE ROW LEVEL SECURITY;

DROP TRIGGER IF EXISTS trg_user_todos_updated_at ON public.user_todos;
CREATE TRIGGER trg_user_todos_updated_at
  BEFORE UPDATE ON public.user_todos
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at_column();

-- 2. User Notes
CREATE TABLE IF NOT EXISTS public.user_notes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  short_id TEXT NOT NULL,
  user_id UUID NOT NULL REFERENCES public.bot_users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  tags JSONB NOT NULL DEFAULT '[]'::jsonb,
  is_pinned BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_user_notes_user_short_id
  ON public.user_notes (user_id, short_id);
CREATE INDEX IF NOT EXISTS idx_user_notes_user_pinned_updated
  ON public.user_notes (user_id, is_pinned DESC, updated_at DESC);

ALTER TABLE public.user_notes ENABLE ROW LEVEL SECURITY;

DROP TRIGGER IF EXISTS trg_user_notes_updated_at ON public.user_notes;
CREATE TRIGGER trg_user_notes_updated_at
  BEFORE UPDATE ON public.user_notes
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at_column();

-- 3. User Countdowns
CREATE TABLE IF NOT EXISTS public.user_countdowns (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  short_id TEXT NOT NULL,
  user_id UUID NOT NULL REFERENCES public.bot_users(id) ON DELETE CASCADE,
  chat_id TEXT NOT NULL,
  title TEXT NOT NULL,
  target_at TIMESTAMPTZ NOT NULL,
  notify_on_reach BOOLEAN NOT NULL DEFAULT true,
  notified_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_user_countdowns_user_short_id
  ON public.user_countdowns (user_id, short_id);
CREATE INDEX IF NOT EXISTS idx_user_countdowns_due
  ON public.user_countdowns (notify_on_reach, target_at)
  WHERE notified_at IS NULL;

ALTER TABLE public.user_countdowns ENABLE ROW LEVEL SECURITY;

DROP TRIGGER IF EXISTS trg_user_countdowns_updated_at ON public.user_countdowns;
CREATE TRIGGER trg_user_countdowns_updated_at
  BEFORE UPDATE ON public.user_countdowns
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at_column();

-- 4. Pomodoro Sessions
CREATE TABLE IF NOT EXISTS public.pomodoro_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.bot_users(id) ON DELETE CASCADE,
  chat_id TEXT NOT NULL,
  label TEXT NULL,
  phase TEXT NOT NULL CHECK (phase IN ('work', 'break', 'completed', 'cancelled')),
  work_minutes INTEGER NOT NULL CHECK (work_minutes >= 1 AND work_minutes <= 120),
  break_minutes INTEGER NOT NULL CHECK (break_minutes >= 1 AND break_minutes <= 60),
  rounds_total INTEGER NOT NULL CHECK (rounds_total >= 1 AND rounds_total <= 12),
  rounds_done INTEGER NOT NULL DEFAULT 0 CHECK (rounds_done >= 0),
  phase_ends_at TIMESTAMPTZ NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_pomodoro_active_ends
  ON public.pomodoro_sessions (is_active, phase_ends_at)
  WHERE is_active = true;
CREATE INDEX IF NOT EXISTS idx_pomodoro_user_active
  ON public.pomodoro_sessions (user_id, is_active);

ALTER TABLE public.pomodoro_sessions ENABLE ROW LEVEL SECURITY;

DROP TRIGGER IF EXISTS trg_pomodoro_sessions_updated_at ON public.pomodoro_sessions;
CREATE TRIGGER trg_pomodoro_sessions_updated_at
  BEFORE UPDATE ON public.pomodoro_sessions
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at_column();

-- 5. Daily Briefing Settings
CREATE TABLE IF NOT EXISTS public.daily_briefing_settings (
  user_id UUID PRIMARY KEY REFERENCES public.bot_users(id) ON DELETE CASCADE,
  chat_id TEXT NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT false,
  send_time_wib TEXT NOT NULL DEFAULT '07:00',
  include_weather_city TEXT NULL,
  last_sent_date TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_daily_briefing_enabled
  ON public.daily_briefing_settings (enabled, send_time_wib)
  WHERE enabled = true;

ALTER TABLE public.daily_briefing_settings ENABLE ROW LEVEL SECURITY;

DROP TRIGGER IF EXISTS trg_daily_briefing_updated_at ON public.daily_briefing_settings;
CREATE TRIGGER trg_daily_briefing_updated_at
  BEFORE UPDATE ON public.daily_briefing_settings
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at_column();

-- 6. User Bookmarks
CREATE TABLE IF NOT EXISTS public.user_bookmarks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  short_id TEXT NOT NULL,
  user_id UUID NOT NULL REFERENCES public.bot_users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  url TEXT NOT NULL,
  tags JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_user_bookmarks_user_short_id
  ON public.user_bookmarks (user_id, short_id);
CREATE INDEX IF NOT EXISTS idx_user_bookmarks_user_created
  ON public.user_bookmarks (user_id, created_at DESC);

ALTER TABLE public.user_bookmarks ENABLE ROW LEVEL SECURITY;

DROP TRIGGER IF EXISTS trg_user_bookmarks_updated_at ON public.user_bookmarks;
CREATE TRIGGER trg_user_bookmarks_updated_at
  BEFORE UPDATE ON public.user_bookmarks
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at_column();
