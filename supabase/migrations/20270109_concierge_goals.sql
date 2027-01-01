-- 小肥肥 AI 管家第 3 切片：长期周期委托（concierge_goals）
-- 宪法 #8 隐私：仅经 service_role 读写（应用层鉴权后以服务客户端操作）；
-- 到期仅生成提案审批卡，绝不跳过用户确认擅自发单或扣款。
-- 本地用 npx supabase migration up 增量执行（默认本地目标，严禁 --remote / db push / db reset / --include-all）；
-- 云端须在解冻窗口按文件名顺序在 SQL Editor 手工执行（严禁无参 db push），须在 20270108 之后执行。

CREATE TABLE IF NOT EXISTS public.concierge_goals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  title text NOT NULL,
  category text NOT NULL,
  cadence text NOT NULL CHECK (cadence IN ('weekly', 'biweekly', 'monthly', 'quarterly')),
  preferred_weekday smallint NULL CHECK (preferred_weekday BETWEEN 0 AND 6),
  preferred_time_slot text NOT NULL DEFAULT '上午',
  budget_yuan integer NULL CHECK (budget_yuan IS NULL OR budget_yuan > 0),
  area text NULL,
  note text NULL,
  prefer_fixed_provider boolean NOT NULL DEFAULT true,
  status text NOT NULL CHECK (status IN ('active', 'paused')) DEFAULT 'active',
  next_run_at timestamptz NOT NULL,
  last_proposed_cycle text NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_concierge_goals_due
  ON public.concierge_goals (status, next_run_at);

CREATE INDEX IF NOT EXISTS idx_concierge_goals_user
  ON public.concierge_goals (user_id, updated_at DESC);

ALTER TABLE public.concierge_goals ENABLE ROW LEVEL SECURITY;

-- 仅 service_role 管理（应用层鉴权后以服务客户端读写）；其余角色全拒
REVOKE ALL ON public.concierge_goals FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.concierge_goals TO service_role;

COMMENT ON TABLE public.concierge_goals IS '管家长期周期委托：到期由巡检幂等生成 goal_due_proposal 提案卡，用户确认后才按老样子发单';
