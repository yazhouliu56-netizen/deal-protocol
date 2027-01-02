-- 双边智能匹配第 1 切片：服务者软语义画像（provider_soft_profiles）
-- 宪法 #8 隐私：仅经 service_role 读写（应用层鉴权后以服务客户端操作）；
-- soft_tags 仅公开非敏服务特质标签，ai_summary 仅一句话事实摘要，
-- 绝不落库手机号/身份证/门牌号/证件图片 URL 或私密评价原文。
-- 本地用 psql 增量执行并登记历史行；云端须在解冻窗口按文件名顺序在 SQL Editor 手工执行
-- （严禁 --remote / db push / db reset / --include-all），须在 20270111 之后执行。

CREATE TABLE IF NOT EXISTS public.provider_soft_profiles (
  provider_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  soft_tags text[] NOT NULL DEFAULT '{}',
  trait_scores jsonb NOT NULL DEFAULT '{}'::jsonb,
  wave1_sent_count integer NOT NULL DEFAULT 0,
  wave1_matched_count integer NOT NULL DEFAULT 0,
  wave1_declined_count integer NOT NULL DEFAULT 0,
  response_reliability numeric(4,3) NOT NULL DEFAULT 0.750,
  ai_summary text NULL,
  last_source_contract_id uuid NULL,
  refreshed_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_provider_soft_profiles_refreshed
  ON public.provider_soft_profiles (refreshed_at DESC);

ALTER TABLE public.provider_soft_profiles ENABLE ROW LEVEL SECURITY;

-- 仅 service_role 管理（应用层鉴权后以服务客户端读写）；其余角色全拒
REVOKE ALL ON public.provider_soft_profiles FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.provider_soft_profiles TO service_role;

COMMENT ON TABLE public.provider_soft_profiles IS '服务者软语义画像：公开评语与波次履约统计派生的非敏特质标签、标准化分项与贝叶斯平滑响应可靠度；不含任何私密评价原文与 PII';
