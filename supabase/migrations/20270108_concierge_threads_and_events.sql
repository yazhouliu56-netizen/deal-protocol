-- 小肥肥 AI 管家第 2 切片：云端跨端记忆 + 后台代谈事件流（concierge_* 三表）
-- 宪法 #8 隐私：仅经 service_role 读写（应用层鉴权后以服务客户端操作），
-- 候选卡只携带脱敏昵称与布尔资质标记，绝不存证件图片 URL / 手机号 / 精确门牌。
-- 本地用 npx supabase migration up 增量执行（默认本地目标，严禁 --remote / db push / db reset）；
-- 云端须在解冻窗口按文件名顺序在 SQL Editor 手工执行（严禁无参 db push），须在 20270107 之后执行。

CREATE TABLE IF NOT EXISTS public.concierge_workspaces (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  butler_name text NOT NULL DEFAULT '小肥肥',
  prefer_fixed_provider boolean NOT NULL DEFAULT true,
  household_group_id uuid NULL,
  current_draft jsonb NULL,
  guided_fields jsonb NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.concierge_threads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('main', 'side')),
  title text NOT NULL DEFAULT '主线对话',
  source_demand_id uuid NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.concierge_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  thread_id uuid NOT NULL REFERENCES public.concierge_threads(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('user', 'assistant', 'system_event')),
  content text NOT NULL,
  card_type text NULL,
  card_payload jsonb NULL,
  source_event_key text NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS concierge_threads_user_kind_updated_idx
  ON public.concierge_threads (user_id, kind, updated_at DESC);

CREATE INDEX IF NOT EXISTS concierge_messages_thread_created_idx
  ON public.concierge_messages (thread_id, created_at ASC);

-- 后台异步事件卡幂等：同一用户同一事件键至多一条（candidate_approval:* / contract_pending_held:* 等）
CREATE UNIQUE INDEX IF NOT EXISTS idx_concierge_messages_user_event_key
  ON public.concierge_messages (user_id, source_event_key)
  WHERE source_event_key IS NOT NULL;

ALTER TABLE public.concierge_workspaces ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.concierge_threads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.concierge_messages ENABLE ROW LEVEL SECURITY;

-- 仅 service_role 管理（应用层鉴权后以服务客户端读写）；其余角色全拒
REVOKE ALL ON public.concierge_workspaces FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.concierge_workspaces TO service_role;
REVOKE ALL ON public.concierge_threads FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.concierge_threads TO service_role;
REVOKE ALL ON public.concierge_messages FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.concierge_messages TO service_role;

COMMENT ON TABLE public.concierge_workspaces IS '管家工作台偏好与当前草稿（每用户一行）：管家名/优先固定熟人/家庭组/进行中草稿与引导字段';
COMMENT ON TABLE public.concierge_threads IS '管家对话线：kind=main 主线（每用户一条）/ side 旁支小窗（可多条），source_demand_id 供旁支上下文追溯';
COMMENT ON TABLE public.concierge_messages IS '管家消息流：后台事件卡以 source_event_key 部分唯一索引保证幂等，向前端只下发脱敏 card_payload';
