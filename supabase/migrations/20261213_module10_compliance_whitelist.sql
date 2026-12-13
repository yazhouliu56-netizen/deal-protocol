-- 模块10（原创模块3）：合规豁免白名单（误判自进化：管理员/AI 复核加白即放行）
CREATE TABLE IF NOT EXISTS public.compliance_whitelist (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pattern text NOT NULL,
  scene text NOT NULL DEFAULT '',
  reason text NOT NULL DEFAULT '',
  source text NOT NULL DEFAULT 'admin',
  enabled boolean NOT NULL DEFAULT true,
  ai_reviewed boolean NOT NULL DEFAULT false,
  created_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS compliance_whitelist_enabled_idx ON public.compliance_whitelist (enabled);

ALTER TABLE public.compliance_whitelist ENABLE ROW LEVEL SECURITY;

-- 仅管理员可读（经 profiles role 判断）；写路径走服务端 service 角色
DROP POLICY IF EXISTS compliance_whitelist_admin_read ON public.compliance_whitelist;
CREATE POLICY compliance_whitelist_admin_read
  ON public.compliance_whitelist FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.id = auth.uid()
        AND (lower(coalesce(p.role, '')) = 'admin' OR upper(coalesce(p.roles, '')) LIKE '%ADMIN%')
    )
  );
