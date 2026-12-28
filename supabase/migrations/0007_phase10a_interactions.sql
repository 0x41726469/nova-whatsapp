-- Phase 10A: WhatsApp Interaction Core (Polls & Status Monitoring metadata)
-- Idempotent migration safe to run on existing Phase 1-9B databases.

CREATE TABLE IF NOT EXISTS public.bot_polls (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  short_id TEXT NOT NULL UNIQUE,
  chat_id TEXT NOT NULL,
  message_id TEXT NOT NULL UNIQUE,
  creator_jid TEXT NOT NULL,
  question TEXT NOT NULL,
  options JSONB NOT NULL DEFAULT '[]'::jsonb,
  selectable_count INTEGER NOT NULL DEFAULT 1 CHECK (selectable_count >= 1 AND selectable_count <= 12),
  poll_enc_key_b64 TEXT NULL,
  raw_message_json JSONB NULL,
  votes_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  is_closed BOOLEAN NOT NULL DEFAULT false,
  created_by UUID NULL REFERENCES public.bot_users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_bot_polls_chat_created
  ON public.bot_polls (chat_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_bot_polls_message_id
  ON public.bot_polls (message_id);

ALTER TABLE public.bot_polls ENABLE ROW LEVEL SECURITY;

DROP TRIGGER IF EXISTS trg_bot_polls_updated_at ON public.bot_polls;
CREATE TRIGGER trg_bot_polls_updated_at
  BEFORE UPDATE ON public.bot_polls
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at_column();
