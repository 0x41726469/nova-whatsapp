-- NOVA WhatsApp Bot — Phase 9B Migration: Stale Processing Task Recovery
-- Idempotent migration extending 0001_initial_schema.sql

ALTER TABLE public.scheduled_tasks
  ADD COLUMN IF NOT EXISTS attempts INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

CREATE INDEX IF NOT EXISTS idx_scheduled_tasks_processing_updated
  ON public.scheduled_tasks (status, updated_at);

CREATE OR REPLACE FUNCTION public.recover_stale_scheduled_tasks(
  p_stale_before TIMESTAMPTZ,
  p_max_attempts INTEGER DEFAULT 3
)
RETURNS TABLE (
  recovered_pending INTEGER,
  marked_failed INTEGER
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_pending_count INTEGER := 0;
  v_failed_count INTEGER := 0;
BEGIN
  WITH to_fail AS (
    UPDATE public.scheduled_tasks
    SET
      status = 'failed',
      last_error = COALESCE(last_error, 'Task exceeded max attempts after stale processing recovery')
    WHERE status = 'processing'
      AND updated_at <= p_stale_before
      AND attempts >= p_max_attempts
    RETURNING id
  )
  SELECT COUNT(*)::INTEGER INTO v_failed_count FROM to_fail;

  WITH to_pending AS (
    UPDATE public.scheduled_tasks
    SET status = 'pending'
    WHERE status = 'processing'
      AND updated_at <= p_stale_before
      AND attempts < p_max_attempts
    RETURNING id
  )
  SELECT COUNT(*)::INTEGER INTO v_pending_count FROM to_pending;

  RETURN QUERY SELECT v_pending_count, v_failed_count;
END;
$$;

REVOKE ALL ON FUNCTION public.recover_stale_scheduled_tasks(TIMESTAMPTZ, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.recover_stale_scheduled_tasks(TIMESTAMPTZ, INTEGER) TO service_role;
