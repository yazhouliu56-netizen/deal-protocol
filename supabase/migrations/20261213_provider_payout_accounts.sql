-- 13A 收款账号绑定：provider_payout_accounts（仅本人读写，完整账号仅服务端可见，前端只回脱敏尾号）。
CREATE TABLE IF NOT EXISTS public.provider_payout_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  channel text NOT NULL CHECK (channel IN ('ALIPAY', 'WECHAT', 'BANK')),
  holder_name text NOT NULL,
  account_no text NOT NULL,
  bank_name text,
  is_default boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS provider_payout_accounts_provider_idx
  ON public.provider_payout_accounts (provider_id, created_at DESC);

ALTER TABLE public.provider_payout_accounts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS provider_payout_accounts_owner_all ON public.provider_payout_accounts;
CREATE POLICY provider_payout_accounts_owner_all
  ON public.provider_payout_accounts
  FOR ALL TO authenticated
  USING (provider_id = auth.uid())
  WITH CHECK (provider_id = auth.uid());
