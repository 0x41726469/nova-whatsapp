-- Phase 12A: Automation Core (Scheduled Messages, Auto Reply, Keyword Triggers, AFK)
-- Idempotent migration safe to run on existing Phase 1-11C databases.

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

-- Extend scheduled_tasks for cross-chat scheduled messages without breaking existing reminders
ALTER TABLE public.scheduled_tasks
  ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'reminder',
  ADD COLUMN IF NOT EXISTS target_chat_id TEXT NULL;

CREATE INDEX IF NOT EXISTS idx_scheduled_tasks_user_kind
  ON public.scheduled_tasks (user_id, kind, status);

-- 1. Auto Reply Rules
CREATE TABLE IF NOT EXISTS public.auto_reply_rules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  short_id TEXT NOT NULL,
  scope_chat_id TEXT NOT NULL,
  owner_user_id UUID NOT NULL REFERENCES public.bot_users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  match_mode TEXT NOT NULL CHECK (match_mode IN ('always', 'exact', 'contains', 'startswith', 'word')),
  trigger_text TEXT NULL,
  response_text TEXT NOT NULL,
  cooldown_sec INTEGER NOT NULL DEFAULT 60 CHECK (cooldown_sec >= 10 AND cooldown_sec <= 86400),
  active_hours_wib TEXT NULL,
  is_enabled BOOLEAN NOT NULL DEFAULT true,
  last_triggered_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_auto_reply_scope_short_id
  ON public.auto_reply_rules (scope_chat_id, short_id);
CREATE INDEX IF NOT EXISTS idx_auto_reply_scope_enabled
  ON public.auto_reply_rules (scope_chat_id, is_enabled);

ALTER TABLE public.auto_reply_rules ENABLE ROW LEVEL SECURITY;

DROP TRIGGER IF EXISTS trg_auto_reply_rules_updated_at ON public.auto_reply_rules;
CREATE TRIGGER trg_auto_reply_rules_updated_at
  BEFORE UPDATE ON public.auto_reply_rules
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at_column();

-- 2. Keyword Triggers
CREATE TABLE IF NOT EXISTS public.keyword_triggers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  short_id TEXT NOT NULL,
  chat_id TEXT NOT NULL,
  created_by UUID NOT NULL REFERENCES public.bot_users(id) ON DELETE CASCADE,
  keyword TEXT NOT NULL,
  match_mode TEXT NOT NULL CHECK (match_mode IN ('exact', 'contains', 'startswith', 'word')),
  action_type TEXT NOT NULL CHECK (action_type IN ('reply', 'react', 'alias')),
  action_value TEXT NOT NULL,
  cooldown_sec INTEGER NOT NULL DEFAULT 30 CHECK (cooldown_sec >= 10 AND cooldown_sec <= 86400),
  is_enabled BOOLEAN NOT NULL DEFAULT true,
  trigger_count INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_keyword_triggers_chat_short_id
  ON public.keyword_triggers (chat_id, short_id);
CREATE INDEX IF NOT EXISTS idx_keyword_triggers_chat_enabled
  ON public.keyword_triggers (chat_id, is_enabled);

ALTER TABLE public.keyword_triggers ENABLE ROW LEVEL SECURITY;

DROP TRIGGER IF EXISTS trg_keyword_triggers_updated_at ON public.keyword_triggers;
CREATE TRIGGER trg_keyword_triggers_updated_at
  BEFORE UPDATE ON public.keyword_triggers
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at_column();

-- 3. User AFK Status
CREATE TABLE IF NOT EXISTS public.user_afk_status (
  user_id UUID PRIMARY KEY REFERENCES public.bot_users(id) ON DELETE CASCADE,
  is_afk BOOLEAN NOT NULL DEFAULT false,
  reason TEXT NULL,
  since_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.user_afk_status ENABLE ROW LEVEL SECURITY;

DROP TRIGGER IF EXISTS trg_user_afk_status_updated_at ON public.user_afk_status;
CREATE TRIGGER trg_user_afk_status_updated_at
  BEFORE UPDATE ON public.user_afk_status
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at_column();
