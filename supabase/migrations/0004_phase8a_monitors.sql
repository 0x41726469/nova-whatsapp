-- NOVA WhatsApp Bot — Phase 8A Migration: Uptime & Latency Monitors
-- Idempotent migration extending 0001_initial_schema.sql

CREATE TABLE IF NOT EXISTS public.uptime_monitors (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.bot_users(id) ON DELETE CASCADE,
  chat_id TEXT NOT NULL,
  target TEXT NOT NULL,
  interval_minutes INTEGER NOT NULL DEFAULT 10 CHECK (interval_minutes >= 5 AND interval_minutes <= 1440),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  last_status TEXT NOT NULL DEFAULT 'unknown' CHECK (last_status IN ('unknown', 'up', 'down')),
  last_status_code INTEGER,
  last_latency_ms INTEGER CHECK (last_latency_ms IS NULL OR last_latency_ms >= 0),
  avg_latency_ms INTEGER CHECK (avg_latency_ms IS NULL OR avg_latency_ms >= 0),
  min_latency_ms INTEGER CHECK (min_latency_ms IS NULL OR min_latency_ms >= 0),
  max_latency_ms INTEGER CHECK (max_latency_ms IS NULL OR max_latency_ms >= 0),
  total_checks INTEGER NOT NULL DEFAULT 0 CHECK (total_checks >= 0),
  total_up INTEGER NOT NULL DEFAULT 0 CHECK (total_up >= 0),
  last_error TEXT,
  next_check_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_checked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_uptime_monitors_due
  ON public.uptime_monitors (is_active, next_check_at);
CREATE INDEX IF NOT EXISTS idx_uptime_monitors_user
  ON public.uptime_monitors (user_id);

DROP TRIGGER IF EXISTS trg_uptime_monitors_updated_at ON public.uptime_monitors;
CREATE TRIGGER trg_uptime_monitors_updated_at
  BEFORE UPDATE ON public.uptime_monitors
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.uptime_monitors ENABLE ROW LEVEL SECURITY;

-- Atomic claiming of due uptime monitors (advances next_check_at while locked)
CREATE OR REPLACE FUNCTION public.claim_due_uptime_monitors(
  p_limit INTEGER DEFAULT 10
)
RETURNS SETOF public.uptime_monitors
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  RETURN QUERY
  WITH due AS (
    SELECT id
    FROM public.uptime_monitors
    WHERE is_active = TRUE
      AND next_check_at <= NOW()
    ORDER BY next_check_at ASC
    LIMIT GREATEST(1, LEAST(p_limit, 50))
    FOR UPDATE SKIP LOCKED
  )
  UPDATE public.uptime_monitors m
  SET next_check_at = NOW() + make_interval(mins => m.interval_minutes)
  FROM due
  WHERE m.id = due.id
  RETURNING m.*;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_due_uptime_monitors(INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_due_uptime_monitors(INTEGER) TO service_role;
