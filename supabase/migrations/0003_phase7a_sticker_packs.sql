-- NOVA WhatsApp Bot — Phase 7A Migration: Sticker Pack Preferences & Metadata Collections
-- Idempotent migration extending 0001_initial_schema.sql

ALTER TABLE public.user_preferences
  ADD COLUMN IF NOT EXISTS sticker_pack_name TEXT,
  ADD COLUMN IF NOT EXISTS sticker_pack_author TEXT;

CREATE TABLE IF NOT EXISTS public.sticker_packs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.bot_users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  author TEXT NOT NULL DEFAULT 'nova-bot',
  entries JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT sticker_packs_user_name_unique UNIQUE (user_id, name)
);

CREATE INDEX IF NOT EXISTS idx_sticker_packs_user_id ON public.sticker_packs (user_id);

DROP TRIGGER IF EXISTS trg_sticker_packs_updated_at ON public.sticker_packs;
CREATE TRIGGER trg_sticker_packs_updated_at
  BEFORE UPDATE ON public.sticker_packs
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.sticker_packs ENABLE ROW LEVEL SECURITY;
