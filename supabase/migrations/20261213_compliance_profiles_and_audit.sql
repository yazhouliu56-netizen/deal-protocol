-- 12 批合规分级基建：地区/品类可配置档案 + 命中审计日志（脱敏）· RLS 全开。
CREATE TABLE IF NOT EXISTS public.compliance_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  region_code text NOT NULL DEFAULT 'CN',
  category_key text NOT NULL DEFAULT '*',
  hard_block_enabled boolean NOT NULL DEFAULT true,
  attire_policy text NOT NULL DEFAULT 'warn' CHECK (attire_policy IN ('allow', 'warn', 'block')),
  age_policy text NOT NULL DEFAULT 'warn' CHECK (age_policy IN ('allow', 'warn', 'block')),
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (region_code, category_key)
);

CREATE TABLE IF NOT EXISTS public.compliance_audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid,
  source text NOT NULL,
  tier text NOT NULL CHECK (tier IN ('hard', 'soft')),
  reasons text[] NOT NULL DEFAULT '{}',
  masked_excerpt text,
  category_key text,
  region_code text NOT NULL DEFAULT 'CN',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS compliance_audit_logs_created_idx ON public.compliance_audit_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS compliance_audit_logs_source_idx ON public.compliance_audit_logs (source, tier);

ALTER TABLE public.compliance_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.compliance_audit_logs ENABLE ROW LEVEL SECURITY;

-- profiles：登录用户可读策略档案（策略非敏感）；写入仅 service_role（RLS 绕过）。
DROP POLICY IF EXISTS compliance_profiles_authenticated_read ON public.compliance_profiles;
CREATE POLICY compliance_profiles_authenticated_read
  ON public.compliance_profiles
  FOR SELECT
  TO authenticated
  USING (true);

-- audit_logs：不建任何策略——RLS 开启且无策略 = anon/authenticated 全拒，仅 service_role 读写。

INSERT INTO public.compliance_profiles (region_code, category_key, hard_block_enabled, attire_policy, age_policy, notes)
VALUES ('CN', '*', true, 'warn', 'warn', '默认档案：违法红线硬拦；着装/年龄偏好走场景分级提示（公开商业场景放行、私密场景温和提醒）')
ON CONFLICT (region_code, category_key) DO NOTHING;
