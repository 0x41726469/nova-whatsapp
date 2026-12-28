-- NOVA WhatsApp Bot — Phase 9A Migration: Privacy Controls & Usage Stats Index
-- Idempotent migration extending 0001_initial_schema.sql

ALTER TABLE public.user_preferences
  ADD COLUMN IF NOT EXISTS save_chat_history BOOLEAN NOT NULL DEFAULT TRUE;

CREATE INDEX IF NOT EXISTS idx_usage_logs_created_at
  ON public.usage_logs (created_at DESC);
