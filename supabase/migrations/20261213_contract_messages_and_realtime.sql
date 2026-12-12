-- 13B 合同内 IM + Realtime 联通：
-- 1) contract_messages（买卖双方沟通室，系统事件可由 service 写入）；
-- 2) disputes 补当事方 SELECT 策略（Realtime postgres_changes 按 RLS 过滤，零策略则用户端收不到）；
-- 3) supabase_realtime publication 扩容（幂等 DO 块）。
-- 策略纪律：全部行内列判定或跨表 EXISTS（contracts），严禁自引用本表子查询（防 13A 递归 500 复发）。

CREATE TABLE IF NOT EXISTS public.contract_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  contract_id uuid NOT NULL REFERENCES public.contracts(id) ON DELETE CASCADE,
  sender_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  sender_role text NOT NULL CHECK (sender_role IN ('customer', 'provider', 'system')),
  msg_type text NOT NULL DEFAULT 'text' CHECK (msg_type IN ('text', 'image', 'system_event')),
  content text NOT NULL DEFAULT '',
  attachment_meta jsonb,
  compliance_flag text,
  read_by_customer_at timestamptz,
  read_by_provider_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS contract_messages_contract_created_idx
  ON public.contract_messages (contract_id, created_at);

ALTER TABLE public.contract_messages ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS contract_messages_party_select ON public.contract_messages;
CREATE POLICY contract_messages_party_select
  ON public.contract_messages
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.contracts c
      WHERE c.id = contract_messages.contract_id
        AND (c.customer_id = auth.uid() OR c.provider_id = auth.uid())
    )
    OR EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.role = 'admin')
  );

DROP POLICY IF EXISTS contract_messages_party_insert ON public.contract_messages;
CREATE POLICY contract_messages_party_insert
  ON public.contract_messages
  FOR INSERT TO authenticated
  WITH CHECK (
    sender_id = auth.uid()
    AND EXISTS (
      SELECT 1 FROM public.contracts c
      WHERE c.id = contract_messages.contract_id
        AND (c.customer_id = auth.uid() OR c.provider_id = auth.uid())
    )
  );

DROP POLICY IF EXISTS contract_messages_party_update_read ON public.contract_messages;
CREATE POLICY contract_messages_party_update_read
  ON public.contract_messages
  FOR UPDATE TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.contracts c
      WHERE c.id = contract_messages.contract_id
        AND (c.customer_id = auth.uid() OR c.provider_id = auth.uid())
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.contracts c
      WHERE c.id = contract_messages.contract_id
        AND (c.customer_id = auth.uid() OR c.provider_id = auth.uid())
    )
  );

-- disputes 当事方读策略（供 Realtime 与客户端直查；写仍走 service API）
DROP POLICY IF EXISTS disputes_party_select ON public.disputes;
CREATE POLICY disputes_party_select
  ON public.disputes
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.contracts c
      WHERE c.id::text = disputes.contract_id
        AND (c.customer_id = auth.uid() OR c.provider_id = auth.uid())
    )
    OR initiator_id = auth.uid()::text
    OR EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.role = 'admin')
  );

-- Publication 幂等扩容
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND tablename = 'contracts') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.contracts;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND tablename = 'milestone_schedules') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.milestone_schedules;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND tablename = 'disputes') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.disputes;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND tablename = 'contract_messages') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.contract_messages;
  END IF;
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'publication extend skipped: %', SQLERRM;
END $$;
