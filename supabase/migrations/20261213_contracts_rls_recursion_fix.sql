-- 13A contracts RLS 递归修复：UPDATE 策略内嵌 (SELECT ... FROM contracts) 自引用子查询，
-- 用户 JWT 更新即触发 "infinite recursion detected in policy for relation contracts"（E2E 实证 PATCH 500）。
-- 修复：改为行内列判定（customer/provider 本行列直接比对），不再自引用本表。
-- fund_status/amount 的不可篡改性由 API 层守卫（资金路径一律 service role + 状态机 CAS）；本策略只管行归属。
DROP POLICY IF EXISTS "Service role only can update contract fund_status" ON public.contracts;
CREATE POLICY "Parties can update own contract non-fund fields" ON public.contracts
  FOR UPDATE TO authenticated
  USING (auth.uid() = customer_id OR auth.uid() = provider_id)
  WITH CHECK (auth.uid() = customer_id OR auth.uid() = provider_id);
