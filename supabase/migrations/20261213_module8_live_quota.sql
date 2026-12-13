-- 模块8（原创模块1）：Live 通话用户级每日配额（持久化，不靠进程内存）
CREATE TABLE IF NOT EXISTS public.live_usage_quotas (
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  usage_date date NOT NULL,
  session_count integer NOT NULL DEFAULT 0,
  reconnect_count integer NOT NULL DEFAULT 0,
  estimated_seconds integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, usage_date)
);

ALTER TABLE public.live_usage_quotas ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS live_usage_quotas_self_read ON public.live_usage_quotas;
CREATE POLICY live_usage_quotas_self_read
  ON public.live_usage_quotas FOR SELECT
  USING (auth.uid() = user_id);
-- 写路径仅服务端 service 角色（令牌签发接口），客户端无写策略。
