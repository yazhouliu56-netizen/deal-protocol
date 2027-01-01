-- 小肥肥 AI 管家第 4 切片（终局收官）：家庭共享协办空间（concierge_shared_spaces）
-- 宪法 #8 隐私：仅经 service_role 读写（应用层鉴权后以服务客户端操作）；
-- 公开页 /spaces/[token] 只下发纯白名单脱敏快照，绝不含 UUID/门牌/联系方式。
-- 本地用 npx supabase migration up 增量执行（默认本地目标，严禁 --remote / db push / db reset / --include-all）；
-- 云端须在解冻窗口按文件名顺序在 SQL Editor 手工执行（严禁无参 db push），须在 20270109 之后执行。

CREATE TABLE IF NOT EXISTS public.concierge_shared_spaces (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  household_group_id uuid NULL,
  share_token text NOT NULL UNIQUE,
  title text NOT NULL DEFAULT '我们家的生活协办空间',
  butler_name text NOT NULL DEFAULT '小肥肥',
  include_upcoming_goals boolean NOT NULL DEFAULT true,
  include_active_progress boolean NOT NULL DEFAULT true,
  include_impact_stats boolean NOT NULL DEFAULT true,
  status text NOT NULL CHECK (status IN ('active', 'revoked')) DEFAULT 'active',
  view_count integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_concierge_shared_spaces_user
  ON public.concierge_shared_spaces (user_id, status, updated_at DESC);

-- 仅 active 链接可被 token 索引命中（作废后立即不可达）
CREATE INDEX IF NOT EXISTS idx_concierge_shared_spaces_active_token
  ON public.concierge_shared_spaces (share_token) WHERE status = 'active';

ALTER TABLE public.concierge_shared_spaces ENABLE ROW LEVEL SECURITY;

-- 仅 service_role 管理（应用层鉴权后以服务客户端读写）；其余角色全拒
REVOKE ALL ON public.concierge_shared_spaces FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.concierge_shared_spaces TO service_role;

COMMENT ON TABLE public.concierge_shared_spaces IS '家庭共享协办空间链接：token 不可枚举，作废即失效；公开面仅经 space-projector 白名单脱敏投影';
