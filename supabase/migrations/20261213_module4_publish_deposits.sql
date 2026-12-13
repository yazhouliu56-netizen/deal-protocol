-- 模块4：¥1 防刷诚意发布金 + payments 流水部分唯一索引
CREATE TABLE IF NOT EXISTS public.demand_publish_deposits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  demand_id uuid REFERENCES public.demands(id) ON DELETE SET NULL,
  amount numeric NOT NULL DEFAULT 1 CHECK (amount > 0),
  status text NOT NULL DEFAULT 'paid' CHECK (status IN ('paid','refunded','forfeited')),
  payment_ref text,
  refund_ref text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS demand_publish_deposits_user_idx
  ON public.demand_publish_deposits (user_id, created_at desc);
CREATE INDEX IF NOT EXISTS demand_publish_deposits_demand_idx
  ON public.demand_publish_deposits (demand_id);

ALTER TABLE public.demand_publish_deposits ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS publish_deposits_self_select ON public.demand_publish_deposits;
CREATE POLICY publish_deposits_self_select ON public.demand_publish_deposits
  FOR SELECT TO authenticated USING (auth.uid() = user_id);
DROP POLICY IF EXISTS publish_deposits_self_insert ON public.demand_publish_deposits;
CREATE POLICY publish_deposits_self_insert ON public.demand_publish_deposits
  FOR INSERT TO authenticated WITH CHECK (auth.uid() = user_id);
DROP POLICY IF EXISTS publish_deposits_self_update ON public.demand_publish_deposits;
CREATE POLICY publish_deposits_self_update ON public.demand_publish_deposits
  FOR UPDATE TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

-- payments 流水防重：同一渠道同一笔交易号只能有一条（部分唯一索引；空号不约束）
CREATE UNIQUE INDEX IF NOT EXISTS payments_channel_trade_uq
  ON public.payments (channel, provider_payment_id)
  WHERE provider_payment_id IS NOT NULL AND provider_payment_id <> '';
