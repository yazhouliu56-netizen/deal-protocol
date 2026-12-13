-- 模块2（推土机第2站）增量迁移：
-- 1) user_saved_addresses 常用地址簿（RLS 仅本人读写）
-- 2) profiles.latitude/longitude 服务方常驻接单坐标（激活 match_providers_nearby）
-- 3) demands.latitude/longitude 需求坐标直存列（旧履约页 select 依赖，迁移文件此前缺席）
-- 4) demand_quotes 多人报价比选（RLS + publication）

CREATE TABLE IF NOT EXISTS public.user_saved_addresses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  label text NOT NULL DEFAULT '常用地址',
  public_area text NOT NULL DEFAULT '',
  exact_address text NOT NULL DEFAULT '',
  latitude double precision,
  longitude double precision,
  is_default boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.user_saved_addresses ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS saved_addr_self_select ON public.user_saved_addresses;
CREATE POLICY saved_addr_self_select ON public.user_saved_addresses
  FOR SELECT TO authenticated USING (auth.uid() = user_id);
DROP POLICY IF EXISTS saved_addr_self_insert ON public.user_saved_addresses;
CREATE POLICY saved_addr_self_insert ON public.user_saved_addresses
  FOR INSERT TO authenticated WITH CHECK (auth.uid() = user_id);
DROP POLICY IF EXISTS saved_addr_self_update ON public.user_saved_addresses;
CREATE POLICY saved_addr_self_update ON public.user_saved_addresses
  FOR UPDATE TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
DROP POLICY IF EXISTS saved_addr_self_delete ON public.user_saved_addresses;
CREATE POLICY saved_addr_self_delete ON public.user_saved_addresses
  FOR DELETE TO authenticated USING (auth.uid() = user_id);

ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS latitude double precision;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS longitude double precision;
ALTER TABLE public.demands ADD COLUMN IF NOT EXISTS latitude double precision;
ALTER TABLE public.demands ADD COLUMN IF NOT EXISTS longitude double precision;

CREATE TABLE IF NOT EXISTS public.demand_quotes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  demand_id uuid NOT NULL REFERENCES public.demands(id) ON DELETE CASCADE,
  provider_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  amount numeric NOT NULL CHECK (amount > 0),
  message text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','selected','rejected','withdrawn')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (demand_id, provider_id)
);

CREATE INDEX IF NOT EXISTS demand_quotes_demand_idx ON public.demand_quotes (demand_id, status);

ALTER TABLE public.demand_quotes ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS demand_quotes_party_select ON public.demand_quotes;
CREATE POLICY demand_quotes_party_select ON public.demand_quotes
  FOR SELECT TO authenticated
  USING (
    provider_id = auth.uid()
    OR EXISTS (
      SELECT 1 FROM public.demands d
      WHERE d.id = demand_quotes.demand_id AND d.demander_id = auth.uid()
    )
    OR EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.role = 'admin')
  );

DROP POLICY IF EXISTS demand_quotes_self_insert ON public.demand_quotes;
CREATE POLICY demand_quotes_self_insert ON public.demand_quotes
  FOR INSERT TO authenticated
  WITH CHECK (provider_id = auth.uid());

DROP POLICY IF EXISTS demand_quotes_self_update ON public.demand_quotes;
CREATE POLICY demand_quotes_self_update ON public.demand_quotes
  FOR UPDATE TO authenticated
  USING (provider_id = auth.uid())
  WITH CHECK (provider_id = auth.uid());

-- Publication 幂等扩容（Realtime 报价实时到达需求方列表）
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND tablename = 'demand_quotes') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.demand_quotes;
  END IF;
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'publication extend skipped: %', SQLERRM;
END $$;
