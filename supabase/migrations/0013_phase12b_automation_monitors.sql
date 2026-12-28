-- Phase 12B: Automation Monitors (RSS, Website Change, Price Monitor)
-- Idempotent migration with RLS enabled on all tables.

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

CREATE TABLE IF NOT EXISTS public.rss_subscriptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  short_id TEXT NOT NULL,
  user_id UUID NOT NULL REFERENCES public.bot_users(id) ON DELETE CASCADE,
  chat_id TEXT NOT NULL,
  title TEXT NOT NULL,
  feed_url TEXT NOT NULL,
  interval_minutes INTEGER NOT NULL DEFAULT 30 CHECK (interval_minutes >= 15 AND interval_minutes <= 1440),
  seen_guids JSONB NOT NULL DEFAULT '[]'::jsonb,
  fail_count INTEGER NOT NULL DEFAULT 0 CHECK (fail_count >= 0),
  last_error TEXT NULL,
  last_checked_at TIMESTAMPTZ NULL,
  is_enabled BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT rss_subscriptions_user_short_id_unique UNIQUE (user_id, short_id)
);

CREATE INDEX IF NOT EXISTS idx_rss_subscriptions_due
  ON public.rss_subscriptions (is_enabled, last_checked_at);

CREATE INDEX IF NOT EXISTS idx_rss_subscriptions_user
  ON public.rss_subscriptions (user_id, created_at DESC);

ALTER TABLE public.rss_subscriptions ENABLE ROW LEVEL SECURITY;

DROP TRIGGER IF EXISTS update_rss_subscriptions_updated_at ON public.rss_subscriptions;
CREATE TRIGGER update_rss_subscriptions_updated_at
  BEFORE UPDATE ON public.rss_subscriptions
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at_column();

CREATE TABLE IF NOT EXISTS public.web_change_monitors (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  short_id TEXT NOT NULL,
  user_id UUID NOT NULL REFERENCES public.bot_users(id) ON DELETE CASCADE,
  chat_id TEXT NOT NULL,
  label TEXT NOT NULL,
  url TEXT NOT NULL,
  interval_minutes INTEGER NOT NULL DEFAULT 30 CHECK (interval_minutes >= 15 AND interval_minutes <= 1440),
  last_hash TEXT NULL,
  last_snippet TEXT NULL,
  fail_count INTEGER NOT NULL DEFAULT 0 CHECK (fail_count >= 0),
  last_error TEXT NULL,
  last_checked_at TIMESTAMPTZ NULL,
  is_enabled BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT web_change_monitors_user_short_id_unique UNIQUE (user_id, short_id)
);

CREATE INDEX IF NOT EXISTS idx_web_change_monitors_due
  ON public.web_change_monitors (is_enabled, last_checked_at);

CREATE INDEX IF NOT EXISTS idx_web_change_monitors_user
  ON public.web_change_monitors (user_id, created_at DESC);

ALTER TABLE public.web_change_monitors ENABLE ROW LEVEL SECURITY;

DROP TRIGGER IF EXISTS update_web_change_monitors_updated_at ON public.web_change_monitors;
CREATE TRIGGER update_web_change_monitors_updated_at
  BEFORE UPDATE ON public.web_change_monitors
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at_column();

CREATE TABLE IF NOT EXISTS public.price_monitors (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  short_id TEXT NOT NULL,
  user_id UUID NOT NULL REFERENCES public.bot_users(id) ON DELETE CASCADE,
  chat_id TEXT NOT NULL,
  label TEXT NOT NULL,
  url TEXT NOT NULL,
  currency TEXT NOT NULL DEFAULT 'IDR',
  target_price BIGINT NULL CHECK (target_price IS NULL OR target_price >= 0),
  last_price BIGINT NULL CHECK (last_price IS NULL OR last_price >= 0),
  interval_minutes INTEGER NOT NULL DEFAULT 60 CHECK (interval_minutes >= 30 AND interval_minutes <= 1440),
  fail_count INTEGER NOT NULL DEFAULT 0 CHECK (fail_count >= 0),
  last_error TEXT NULL,
  last_checked_at TIMESTAMPTZ NULL,
  is_enabled BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT price_monitors_user_short_id_unique UNIQUE (user_id, short_id)
);

CREATE INDEX IF NOT EXISTS idx_price_monitors_due
  ON public.price_monitors (is_enabled, last_checked_at);

CREATE INDEX IF NOT EXISTS idx_price_monitors_user
  ON public.price_monitors (user_id, created_at DESC);

ALTER TABLE public.price_monitors ENABLE ROW LEVEL SECURITY;

DROP TRIGGER IF EXISTS update_price_monitors_updated_at ON public.price_monitors;
CREATE TRIGGER update_price_monitors_updated_at
  BEFORE UPDATE ON public.price_monitors
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at_column();
