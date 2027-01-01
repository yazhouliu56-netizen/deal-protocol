-- 20270105: verified_gender 性别列 + provider_qualifications 写入 RLS 收紧（第2-4A刀）
-- 顺序：须在 20270104_dispatch_waves_and_online_sync.sql 之后执行（管理员判定函数
-- public.is_admin_profile(uuid) / public.is_admin() 由 20261231_privacy_rls_hardening.sql 建立）。
-- 安全口径：仅增列 + 收紧策略，语义只收不放；服务端一律走 service_role 不受影响；
-- 前端/E2E 对 provider_qualifications 无直查直删（唯一删除方为 service_role 清理脚本）。
-- 本迁移不触碰任何无关表（尤其 spatial_ref_sys）。

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS verified_gender TEXT
  CHECK (verified_gender IN ('male', 'female'));

COMMENT ON COLUMN public.profiles.verified_gender IS '实名身份证第17位派生性别（male/female，服务端内存派生写入，禁回显证件原号）';

ALTER TABLE public.provider_qualifications ENABLE ROW LEVEL SECURITY;

-- 删除全部旧策略（含 20260723 动态批量策略与 20261213 legacy 全放行策略），策略名以 pg_policies 实查为准，幂等可重跑。
DO $$
DECLARE pol record;
BEGIN
  FOR pol IN
    SELECT policyname FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'provider_qualifications'
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.provider_qualifications', pol.policyname);
  END LOOP;
END $$;

REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.provider_qualifications FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.provider_qualifications TO service_role;
GRANT SELECT ON public.provider_qualifications TO authenticated;

-- 明确读取面：仅本人（user_id = auth.uid()）或管理员可查；写入一律经服务端 service_role。
CREATE POLICY provider_qualifications_select_own_admin
  ON public.provider_qualifications
  FOR SELECT TO authenticated
  USING (user_id = auth.uid() OR public.is_admin_profile(auth.uid()));
