-- Phase 10B: Group Info, Group Events, & Interactive Settings
-- Idempotent migration safe to run on existing Phase 1-10A databases.

CREATE TABLE IF NOT EXISTS public.group_settings (
  chat_id TEXT PRIMARY KEY,
  welcome_enabled BOOLEAN NOT NULL DEFAULT false,
  welcome_message TEXT NULL,
  leave_enabled BOOLEAN NOT NULL DEFAULT false,
  events_enabled BOOLEAN NOT NULL DEFAULT false,
  interactive_enabled BOOLEAN NOT NULL DEFAULT true,
  updated_by UUID NULL REFERENCES public.bot_users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.group_settings ENABLE ROW LEVEL SECURITY;

DROP TRIGGER IF EXISTS trg_group_settings_updated_at ON public.group_settings;
CREATE TRIGGER trg_group_settings_updated_at
  BEFORE UPDATE ON public.group_settings
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at_column();
