-- 20261230: 通知类型全集 + 钱包原子入账 + 72h 助力防刷/并发预锁/过期释放（第 3 刀）
-- 只增不改既有语义（宪法 #2）：重建 notifications.type CHECK 为代码现实并集；
-- 新增 released_yuan 审计列；重复助力清理后补唯一索引；新增 3 个 SECURITY DEFINER RPC。
-- 安全红线：全部资金/助力 RPC 显式 REVOKE FROM PUBLIC, anon, authenticated，仅 GRANT TO service_role。

-- ── a) notifications.type 全集重建（20261213 原 15 项 ∪ 历史被后序 DROP 抹掉的 pay/sos_alert/contract_expired ∪ 现行代码 complete/contract_update/maintenance_due/warranty 系 9 项，共 30 项）──
ALTER TABLE public.notifications DROP CONSTRAINT IF EXISTS chk_notification_type;
ALTER TABLE public.notifications ADD CONSTRAINT chk_notification_type
  CHECK (type IN (
    'system', 'order', 'finance', 'arbitration',
    'safety', 'dispute', 'dispute_proposal', 'dispute_resolved',
    'cert_review', 'contract_settled', 'contract_negotiate',
    'match', 'demand_match', 'payment', 'review',
    'pay', 'sos_alert', 'contract_expired',
    'complete', 'contract_update', 'maintenance_due',
    'warranty_expired', 'warranty_claim_created', 'warranty_accepted',
    'warranty_rejected', 'warranty_disputed', 'warranty_review_pending',
    'warranty_proof', 'warranty_completed', 'warranty_decided'
  ));

-- ── c) 72h 助力：过期/终态释放审计列（未核销预锁额度的释放留痕）──
ALTER TABLE public.demand_boost_sessions
  ADD COLUMN IF NOT EXISTS released_yuan numeric(12,2) NOT NULL DEFAULT 0 CHECK (released_yuan >= 0);

-- 历史重复助力清理：同 (session_id, helper_id) 只留首条（created_at 最早、id 最小）
DELETE FROM public.demand_boost_assists a
USING public.demand_boost_assists b
WHERE a.session_id = b.session_id
  AND a.helper_id = b.helper_id
  AND (a.created_at > b.created_at OR (a.created_at = b.created_at AND a.id::text > b.id::text));

-- 清理后按剩余助力行重算未发放会话的水位（重复行已多扣的水位回补，未落 payout 的会话才动）
UPDATE public.demand_boost_sessions s
SET consumed_yuan = COALESCE((SELECT SUM(a.amount_yuan) FROM public.demand_boost_assists a WHERE a.session_id = s.id), 0),
    remaining_yuan = CASE WHEN s.status = 'expired' THEN s.remaining_yuan
      ELSE GREATEST(s.target_yuan - COALESCE((SELECT SUM(a.amount_yuan) FROM public.demand_boost_assists a WHERE a.session_id = s.id), 0) - s.released_yuan, 0) END,
    status = CASE WHEN s.status = 'expired' THEN 'expired'
      WHEN GREATEST(s.target_yuan - COALESCE((SELECT SUM(a.amount_yuan) FROM public.demand_boost_assists a WHERE a.session_id = s.id), 0) - s.released_yuan, 0) = 0 THEN 'settled'
      ELSE 'active' END
WHERE s.status IN ('active', 'settled', 'expired')
  AND NOT EXISTS (SELECT 1 FROM public.demand_feedback_payouts p WHERE p.session_id = s.id);

-- 同一助力人对同一会话只能助力一次（数据库唯一兜底，并发重复插入整笔拒绝）
CREATE UNIQUE INDEX IF NOT EXISTS uq_demand_boost_assists_session_helper
  ON public.demand_boost_assists (session_id, helper_id);

-- ── b) 供给钱包原子入账（事务内锁行 + marker 幂等查重 + 加款 + 写流水一气完成）──
CREATE OR REPLACE FUNCTION public.credit_provider_wallet_once(
  p_provider_id uuid, p_cents integer, p_type text, p_order_id uuid, p_description text, p_marker text
) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF p_cents IS NULL OR p_cents <= 0 THEN RETURN 0; END IF;
  INSERT INTO public.provider_wallets (provider_id, balance)
  VALUES (p_provider_id, 0) ON CONFLICT (provider_id) DO NOTHING;
  PERFORM 1 FROM public.provider_wallets WHERE provider_id = p_provider_id FOR UPDATE;
  IF EXISTS (
    SELECT 1 FROM public.wallet_logs
    WHERE provider_id = p_provider_id AND type = p_type AND position(p_marker IN description) > 0
  ) THEN
    RETURN 0;
  END IF;
  UPDATE public.provider_wallets
  SET balance = balance + (p_cents::numeric / 100), updated_at = now()
  WHERE provider_id = p_provider_id;
  INSERT INTO public.wallet_logs (provider_id, amount, type, order_id, description)
  VALUES (p_provider_id, p_cents::numeric / 100, p_type, p_order_id, p_description);
  RETURN p_cents;
END;
$$;
REVOKE ALL ON FUNCTION public.credit_provider_wallet_once(uuid, integer, text, uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.credit_provider_wallet_once(uuid, integer, text, uuid, text, text) TO service_role;

-- ── c) 72h 助力原子预锁：锁会话行 → 状态/过期/重复/水位校验 → 插助力行 → 扣水位，一事务完成；
-- 任一步失败整笔回滚（并发重试绝不重复扣水位）；过期时顺带释放未核销预锁并留痕 released_yuan。──
CREATE OR REPLACE FUNCTION public.apply_boost_assist_atomic(
  p_session_id uuid, p_helper_id uuid, p_amount_yuan numeric,
  p_helper_is_new_realname boolean, p_same_household boolean, p_crit_kind text, p_week_of date
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_s record; v_assist record; v_new_remaining numeric;
BEGIN
  SELECT * INTO v_s FROM public.demand_boost_sessions WHERE id = p_session_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'SESSION_NOT_FOUND');
  END IF;
  IF v_s.status = 'active' AND v_s.expires_at <= now() THEN
    UPDATE public.demand_boost_sessions
    SET status = 'expired', released_yuan = released_yuan + v_s.remaining_yuan, remaining_yuan = 0
    WHERE id = p_session_id;
    RETURN jsonb_build_object('ok', false, 'code', 'SESSION_EXPIRED');
  END IF;
  IF v_s.status <> 'active' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'SESSION_CLOSED');
  END IF;
  IF EXISTS (SELECT 1 FROM public.demand_boost_assists WHERE session_id = p_session_id AND helper_id = p_helper_id) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'DUPLICATE_ASSIST');
  END IF;
  IF p_amount_yuan IS NULL OR p_amount_yuan <= 0 OR p_amount_yuan > v_s.remaining_yuan THEN
    RETURN jsonb_build_object('ok', false, 'code', 'INSUFFICIENT_REMAINING');
  END IF;
  BEGIN
    INSERT INTO public.demand_boost_assists (session_id, helper_id, helper_is_new_realname, same_household, amount_yuan, crit_kind, week_of)
    VALUES (p_session_id, p_helper_id, p_helper_is_new_realname, p_same_household, p_amount_yuan, p_crit_kind, p_week_of)
    RETURNING * INTO v_assist;
  EXCEPTION WHEN unique_violation THEN
    RETURN jsonb_build_object('ok', false, 'code', 'DUPLICATE_ASSIST');
  END;
  v_new_remaining := v_s.remaining_yuan - p_amount_yuan;
  UPDATE public.demand_boost_sessions
  SET remaining_yuan = v_new_remaining,
      consumed_yuan = consumed_yuan + p_amount_yuan,
      status = CASE WHEN v_new_remaining <= 0 THEN 'settled' ELSE 'active' END
  WHERE id = p_session_id;
  RETURN jsonb_build_object(
    'ok', true, 'assist', to_jsonb(v_assist),
    'remaining_yuan', v_new_remaining,
    'consumed_yuan', v_s.consumed_yuan + p_amount_yuan,
    'status', CASE WHEN v_new_remaining <= 0 THEN 'settled' ELSE 'active' END);
END;
$$;
REVOKE ALL ON FUNCTION public.apply_boost_assist_atomic(uuid, uuid, numeric, boolean, boolean, text, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_boost_assist_atomic(uuid, uuid, numeric, boolean, boolean, text, date) TO service_role;

-- ── c) 会话过期原子释放：active → expired，未核销预锁 remaining 全额转 released_yuan 留痕并归零占用 ──
CREATE OR REPLACE FUNCTION public.expire_boost_session_atomic(p_session_id uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_s record;
BEGIN
  SELECT * INTO v_s FROM public.demand_boost_sessions WHERE id = p_session_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'SESSION_NOT_FOUND');
  END IF;
  IF v_s.status = 'active' THEN
    UPDATE public.demand_boost_sessions
    SET status = 'expired', released_yuan = released_yuan + v_s.remaining_yuan, remaining_yuan = 0
    WHERE id = p_session_id
    RETURNING * INTO v_s;
  END IF;
  RETURN jsonb_build_object(
    'ok', true, 'status', v_s.status,
    'remaining_yuan', v_s.remaining_yuan,
    'released_yuan', v_s.released_yuan,
    'consumed_yuan', v_s.consumed_yuan);
END;
$$;
REVOKE ALL ON FUNCTION public.expire_boost_session_atomic(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.expire_boost_session_atomic(uuid) TO service_role;
