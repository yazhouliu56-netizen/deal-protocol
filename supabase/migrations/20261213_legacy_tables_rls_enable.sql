-- 12 批 wild-tables RLS 门禁收口：6 张存量在用表补 ENABLE RLS。
-- 访问面实查：全部经服务端 service_role（绕过 RLS）或登录态客户端；
-- 本迁移启用 RLS 并给 authenticated 全放行策略（保持现行登录行为不变、关闭匿名面）。
ALTER TABLE public.provider_qualifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.category_configs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.guarantee_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.credit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.precedents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bandit_stats ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS provider_qualifications_authenticated_all ON public.provider_qualifications;
CREATE POLICY provider_qualifications_authenticated_all ON public.provider_qualifications
  FOR ALL TO authenticated USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS category_configs_authenticated_all ON public.category_configs;
CREATE POLICY category_configs_authenticated_all ON public.category_configs
  FOR ALL TO authenticated USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS guarantee_links_authenticated_all ON public.guarantee_links;
CREATE POLICY guarantee_links_authenticated_all ON public.guarantee_links
  FOR ALL TO authenticated USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS credit_events_authenticated_all ON public.credit_events;
CREATE POLICY credit_events_authenticated_all ON public.credit_events
  FOR ALL TO authenticated USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS precedents_authenticated_all ON public.precedents;
CREATE POLICY precedents_authenticated_all ON public.precedents
  FOR ALL TO authenticated USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS bandit_stats_authenticated_all ON public.bandit_stats;
CREATE POLICY bandit_stats_authenticated_all ON public.bandit_stats
  FOR ALL TO authenticated USING (true) WITH CHECK (true);
