-- NOVA WhatsApp Bot — Phase 6 Migration: Atomic Wallet RPCs & Scheduled Task Claiming
-- Idempotent migration extending 0001_initial_schema.sql

-- 1. Ensure required Phase 6 columns & status constraints exist
ALTER TABLE public.token_wallets
  ADD COLUMN IF NOT EXISTS last_daily_at TIMESTAMPTZ;

ALTER TABLE public.scheduled_tasks
  ADD COLUMN IF NOT EXISTS attempts INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_error TEXT;

DO $$
BEGIN
  ALTER TABLE public.scheduled_tasks
    DROP CONSTRAINT IF EXISTS scheduled_tasks_status_check;
  ALTER TABLE public.scheduled_tasks
    ADD CONSTRAINT scheduled_tasks_status_check
    CHECK (status IN ('pending', 'processing', 'running', 'sent', 'completed', 'failed', 'cancelled'));
END;
$$;

-- 2. Atomic single-wallet transaction RPC
CREATE OR REPLACE FUNCTION public.apply_token_transaction(
  p_user_id UUID,
  p_amount BIGINT,
  p_tx_type TEXT,
  p_reason TEXT,
  p_reference_id TEXT DEFAULT NULL,
  p_metadata JSONB DEFAULT '{}'::jsonb
)
RETURNS TABLE (
  wallet_id UUID,
  balance BIGINT,
  lifetime_earned BIGINT,
  lifetime_spent BIGINT,
  transaction_id UUID
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_wallet public.token_wallets%ROWTYPE;
  v_new_balance BIGINT;
  v_new_earned BIGINT;
  v_new_spent BIGINT;
  v_tx_id UUID;
BEGIN
  IF p_amount = 0 THEN
    RAISE EXCEPTION 'Transaction amount cannot be zero';
  END IF;

  INSERT INTO public.token_wallets (user_id, balance, lifetime_earned, lifetime_spent)
  VALUES (p_user_id, 0, 0, 0)
  ON CONFLICT (user_id) DO NOTHING;

  SELECT *
  INTO v_wallet
  FROM public.token_wallets
  WHERE user_id = p_user_id
  FOR UPDATE;

  v_new_balance := v_wallet.balance + p_amount;
  IF v_new_balance < 0 THEN
    RAISE EXCEPTION 'Insufficient balance (current: %, delta: %)', v_wallet.balance, p_amount
      USING ERRCODE = 'P0001';
  END IF;

  v_new_earned := v_wallet.lifetime_earned + CASE WHEN p_amount > 0 THEN p_amount ELSE 0 END;
  v_new_spent := v_wallet.lifetime_spent + CASE WHEN p_amount < 0 THEN ABS(p_amount) ELSE 0 END;

  UPDATE public.token_wallets
  SET
    balance = v_new_balance,
    lifetime_earned = v_new_earned,
    lifetime_spent = v_new_spent
  WHERE id = v_wallet.id;

  INSERT INTO public.token_transactions (
    wallet_id,
    amount,
    balance_after,
    tx_type,
    reason,
    reference_id,
    metadata
  )
  VALUES (
    v_wallet.id,
    p_amount,
    v_new_balance,
    p_tx_type,
    p_reason,
    p_reference_id,
    COALESCE(p_metadata, '{}'::jsonb)
  )
  RETURNING id INTO v_tx_id;

  RETURN QUERY SELECT v_wallet.id, v_new_balance, v_new_earned, v_new_spent, v_tx_id;
END;
$$;

-- 3. Atomic 24-hour daily reward claim RPC
CREATE OR REPLACE FUNCTION public.claim_daily_reward(
  p_user_id UUID,
  p_reward_amount BIGINT
)
RETURNS TABLE (
  claimed BOOLEAN,
  balance BIGINT,
  next_claim_at TIMESTAMPTZ,
  reward_amount BIGINT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_wallet public.token_wallets%ROWTYPE;
  v_now TIMESTAMPTZ := NOW();
  v_new_balance BIGINT;
BEGIN
  IF p_reward_amount <= 0 THEN
    RAISE EXCEPTION 'Daily reward amount must be positive';
  END IF;

  INSERT INTO public.token_wallets (user_id, balance, lifetime_earned, lifetime_spent)
  VALUES (p_user_id, 0, 0, 0)
  ON CONFLICT (user_id) DO NOTHING;

  SELECT *
  INTO v_wallet
  FROM public.token_wallets
  WHERE user_id = p_user_id
  FOR UPDATE;

  IF v_wallet.last_daily_at IS NOT NULL AND v_wallet.last_daily_at > (v_now - INTERVAL '24 hours') THEN
    RETURN QUERY SELECT
      FALSE,
      v_wallet.balance,
      v_wallet.last_daily_at + INTERVAL '24 hours',
      0::BIGINT;
    RETURN;
  END IF;

  v_new_balance := v_wallet.balance + p_reward_amount;

  UPDATE public.token_wallets
  SET
    balance = v_new_balance,
    lifetime_earned = v_wallet.lifetime_earned + p_reward_amount,
    last_daily_at = v_now
  WHERE id = v_wallet.id;

  INSERT INTO public.token_transactions (
    wallet_id,
    amount,
    balance_after,
    tx_type,
    reason,
    metadata
  )
  VALUES (
    v_wallet.id,
    p_reward_amount,
    v_new_balance,
    'reward',
    'Daily reward claim',
    jsonb_build_object('claimed_at', v_now)
  );

  RETURN QUERY SELECT
    TRUE,
    v_new_balance,
    v_now + INTERVAL '24 hours',
    p_reward_amount;
END;
$$;

-- 4. Atomic deadlock-free token transfer RPC
CREATE OR REPLACE FUNCTION public.transfer_tokens(
  p_from_user_id UUID,
  p_to_user_id UUID,
  p_amount BIGINT,
  p_reason TEXT DEFAULT 'User transfer'
)
RETURNS TABLE (
  from_balance BIGINT,
  to_balance BIGINT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_first_uid UUID;
  v_second_uid UUID;
  v_from_wallet public.token_wallets%ROWTYPE;
  v_to_wallet public.token_wallets%ROWTYPE;
  v_from_new BIGINT;
  v_to_new BIGINT;
BEGIN
  IF p_from_user_id = p_to_user_id THEN
    RAISE EXCEPTION 'Cannot transfer tokens to yourself' USING ERRCODE = 'P0001';
  END IF;
  IF p_amount <= 0 THEN
    RAISE EXCEPTION 'Transfer amount must be positive' USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.token_wallets (user_id, balance, lifetime_earned, lifetime_spent)
  VALUES (p_from_user_id, 0, 0, 0), (p_to_user_id, 0, 0, 0)
  ON CONFLICT (user_id) DO NOTHING;

  v_first_uid := LEAST(p_from_user_id, p_to_user_id);
  v_second_uid := GREATEST(p_from_user_id, p_to_user_id);

  -- Deterministic lock ordering to prevent deadlocks
  PERFORM 1 FROM public.token_wallets WHERE user_id = v_first_uid FOR UPDATE;
  PERFORM 1 FROM public.token_wallets WHERE user_id = v_second_uid FOR UPDATE;

  SELECT * INTO v_from_wallet FROM public.token_wallets WHERE user_id = p_from_user_id;
  SELECT * INTO v_to_wallet FROM public.token_wallets WHERE user_id = p_to_user_id;

  IF v_from_wallet.balance < p_amount THEN
    RAISE EXCEPTION 'Insufficient balance (current: %, required: %)', v_from_wallet.balance, p_amount
      USING ERRCODE = 'P0001';
  END IF;

  v_from_new := v_from_wallet.balance - p_amount;
  v_to_new := v_to_wallet.balance + p_amount;

  UPDATE public.token_wallets
  SET
    balance = v_from_new,
    lifetime_spent = v_from_wallet.lifetime_spent + p_amount
  WHERE id = v_from_wallet.id;

  UPDATE public.token_wallets
  SET
    balance = v_to_new,
    lifetime_earned = v_to_wallet.lifetime_earned + p_amount
  WHERE id = v_to_wallet.id;

  INSERT INTO public.token_transactions (wallet_id, amount, balance_after, tx_type, reason, metadata)
  VALUES
    (v_from_wallet.id, -p_amount, v_from_new, 'debit', p_reason, jsonb_build_object('to_user_id', p_to_user_id)),
    (v_to_wallet.id, p_amount, v_to_new, 'credit', p_reason, jsonb_build_object('from_user_id', p_from_user_id));

  RETURN QUERY SELECT v_from_new, v_to_new;
END;
$$;

-- 5. Atomic scheduled task claiming RPC (FOR UPDATE SKIP LOCKED)
CREATE OR REPLACE FUNCTION public.claim_due_scheduled_tasks(
  p_limit INTEGER DEFAULT 10
)
RETURNS SETOF public.scheduled_tasks
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  RETURN QUERY
  WITH due AS (
    SELECT id
    FROM public.scheduled_tasks
    WHERE status = 'pending'
      AND run_at <= NOW()
    ORDER BY run_at ASC
    LIMIT GREATEST(1, LEAST(p_limit, 100))
    FOR UPDATE SKIP LOCKED
  )
  UPDATE public.scheduled_tasks t
  SET
    status = 'processing',
    attempts = t.attempts + 1
  FROM due
  WHERE t.id = due.id
  RETURNING t.*;
END;
$$;

-- 6. Strict RPC permissions: revoke from PUBLIC/anon/authenticated, grant ONLY to service_role
REVOKE ALL ON FUNCTION public.apply_token_transaction(UUID, BIGINT, TEXT, TEXT, TEXT, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_token_transaction(UUID, BIGINT, TEXT, TEXT, TEXT, JSONB) TO service_role;

REVOKE ALL ON FUNCTION public.claim_daily_reward(UUID, BIGINT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_daily_reward(UUID, BIGINT) TO service_role;

REVOKE ALL ON FUNCTION public.transfer_tokens(UUID, UUID, BIGINT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.transfer_tokens(UUID, UUID, BIGINT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.claim_due_scheduled_tasks(INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_due_scheduled_tasks(INTEGER) TO service_role;
