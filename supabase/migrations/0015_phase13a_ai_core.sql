-- Phase 13A: AI Core (User Memories, Personas, & Active Persona/Prompt Preferences)
-- Idempotent migration with RLS enabled on all new tables.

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

ALTER TABLE public.user_preferences
  ADD COLUMN IF NOT EXISTS active_persona_key TEXT NULL,
  ADD COLUMN IF NOT EXISTS custom_system_prompt TEXT NULL;

CREATE TABLE IF NOT EXISTS public.ai_user_memories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  short_id TEXT NOT NULL,
  user_id UUID NOT NULL REFERENCES public.bot_users(id) ON DELETE CASCADE,
  fact TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT ai_user_memories_user_short_id_unique UNIQUE (user_id, short_id)
);

CREATE INDEX IF NOT EXISTS idx_ai_user_memories_user
  ON public.ai_user_memories (user_id, created_at DESC);

ALTER TABLE public.ai_user_memories ENABLE ROW LEVEL SECURITY;

DROP TRIGGER IF EXISTS update_ai_user_memories_updated_at ON public.ai_user_memories;
CREATE TRIGGER update_ai_user_memories_updated_at
  BEFORE UPDATE ON public.ai_user_memories
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at_column();

CREATE TABLE IF NOT EXISTS public.ai_personas (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  short_id TEXT NOT NULL,
  user_id UUID NOT NULL REFERENCES public.bot_users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  system_prompt TEXT NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT ai_personas_user_short_id_unique UNIQUE (user_id, short_id)
);

CREATE INDEX IF NOT EXISTS idx_ai_personas_user
  ON public.ai_personas (user_id, created_at DESC);

ALTER TABLE public.ai_personas ENABLE ROW LEVEL SECURITY;

DROP TRIGGER IF EXISTS update_ai_personas_updated_at ON public.ai_personas;
CREATE TRIGGER update_ai_personas_updated_at
  BEFORE UPDATE ON public.ai_personas
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at_column();
