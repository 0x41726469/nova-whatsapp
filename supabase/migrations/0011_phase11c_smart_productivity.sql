-- Phase 11C: Smart Productivity & Knowledge (Calendar, Voice Notes, Personal Knowledge Base)
-- Idempotent migration safe to run on existing Phase 1-11B databases.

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

-- 1. User Calendar Events
CREATE TABLE IF NOT EXISTS public.user_calendar_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  short_id TEXT NOT NULL,
  user_id UUID NOT NULL REFERENCES public.bot_users(id) ON DELETE CASCADE,
  uid TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NULL,
  location TEXT NULL,
  start_at TIMESTAMPTZ NOT NULL,
  end_at TIMESTAMPTZ NULL,
  all_day BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, uid)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_user_calendar_user_short_id
  ON public.user_calendar_events (user_id, short_id);
CREATE INDEX IF NOT EXISTS idx_user_calendar_user_start
  ON public.user_calendar_events (user_id, start_at ASC);

ALTER TABLE public.user_calendar_events ENABLE ROW LEVEL SECURITY;

DROP TRIGGER IF EXISTS trg_user_calendar_events_updated_at ON public.user_calendar_events;
CREATE TRIGGER trg_user_calendar_events_updated_at
  BEFORE UPDATE ON public.user_calendar_events
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at_column();

-- 2. User Voice Notes
CREATE TABLE IF NOT EXISTS public.user_voice_notes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  short_id TEXT NOT NULL,
  user_id UUID NOT NULL REFERENCES public.bot_users(id) ON DELETE CASCADE,
  title TEXT NULL,
  transcript TEXT NULL,
  duration_sec INTEGER NULL CHECK (duration_sec IS NULL OR duration_sec >= 0),
  storage_name TEXT NULL,
  mime_type TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_user_voice_notes_user_short_id
  ON public.user_voice_notes (user_id, short_id);
CREATE INDEX IF NOT EXISTS idx_user_voice_notes_user_created
  ON public.user_voice_notes (user_id, created_at DESC);

ALTER TABLE public.user_voice_notes ENABLE ROW LEVEL SECURITY;

DROP TRIGGER IF EXISTS trg_user_voice_notes_updated_at ON public.user_voice_notes;
CREATE TRIGGER trg_user_voice_notes_updated_at
  BEFORE UPDATE ON public.user_voice_notes
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at_column();

-- 3. Personal Knowledge Base Entries
CREATE TABLE IF NOT EXISTS public.user_kb_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  short_id TEXT NOT NULL,
  user_id UUID NOT NULL REFERENCES public.bot_users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  source_url TEXT NULL,
  tags JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_user_kb_user_short_id
  ON public.user_kb_entries (user_id, short_id);
CREATE INDEX IF NOT EXISTS idx_user_kb_user_updated
  ON public.user_kb_entries (user_id, updated_at DESC);

ALTER TABLE public.user_kb_entries ENABLE ROW LEVEL SECURITY;

DROP TRIGGER IF EXISTS trg_user_kb_entries_updated_at ON public.user_kb_entries;
CREATE TRIGGER trg_user_kb_entries_updated_at
  BEFORE UPDATE ON public.user_kb_entries
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at_column();
