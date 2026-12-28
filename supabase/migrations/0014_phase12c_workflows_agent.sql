-- Phase 12C: Workflow Chains, Smart Automation, & Autonomous AI Agent Runs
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

CREATE TABLE IF NOT EXISTS public.automation_workflows (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  short_id TEXT NOT NULL,
  user_id UUID NOT NULL REFERENCES public.bot_users(id) ON DELETE CASCADE,
  chat_id TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NULL,
  trigger_type TEXT NOT NULL DEFAULT 'manual'
    CHECK (trigger_type IN ('manual', 'schedule_wib', 'keyword', 'rss_new', 'web_changed', 'price_below', 'uptime_down')),
  trigger_config JSONB NOT NULL DEFAULT '{}'::jsonb,
  steps_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'paused')),
  last_run_at TIMESTAMPTZ NULL,
  run_count INTEGER NOT NULL DEFAULT 0 CHECK (run_count >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT automation_workflows_user_short_id_unique UNIQUE (user_id, short_id)
);

CREATE INDEX IF NOT EXISTS idx_automation_workflows_user
  ON public.automation_workflows (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_automation_workflows_active_trigger
  ON public.automation_workflows (status, trigger_type);

ALTER TABLE public.automation_workflows ENABLE ROW LEVEL SECURITY;

DROP TRIGGER IF EXISTS update_automation_workflows_updated_at ON public.automation_workflows;
CREATE TRIGGER update_automation_workflows_updated_at
  BEFORE UPDATE ON public.automation_workflows
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at_column();

CREATE TABLE IF NOT EXISTS public.workflow_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workflow_id UUID NOT NULL REFERENCES public.automation_workflows(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.bot_users(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('success', 'failed', 'aborted')),
  steps_log JSONB NOT NULL DEFAULT '[]'::jsonb,
  error_message TEXT NULL,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_workflow_runs_workflow
  ON public.workflow_runs (workflow_id, started_at DESC);

ALTER TABLE public.workflow_runs ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS public.agent_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.bot_users(id) ON DELETE CASCADE,
  goal TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('completed', 'max_steps', 'failed')),
  steps_taken INTEGER NOT NULL DEFAULT 0 CHECK (steps_taken >= 0),
  trace_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  final_answer TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_agent_runs_user
  ON public.agent_runs (user_id, created_at DESC);

ALTER TABLE public.agent_runs ENABLE ROW LEVEL SECURITY;
