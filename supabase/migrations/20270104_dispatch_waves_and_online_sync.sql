-- 全站重整第 5 批：分波次派单持久化（进程内 setTimeout 易失 → demand_dispatch_waves 真源）
-- + 双在线对齐回填（档案 is_online=false 时同步供给池下线，matcher 有效在线 = 双侧同真）。
-- 宪法 #10 降级：表缺席时应用层回落进程内定时器（见 wave-dispatch.ts），本迁移只增表不改既有语义。

CREATE TABLE IF NOT EXISTS public.demand_dispatch_waves (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  demand_id uuid NOT NULL REFERENCES public.demands(id) ON DELETE CASCADE,
  protocol_id uuid,
  title text NOT NULL DEFAULT '',
  is_multi_quote boolean NOT NULL DEFAULT false,
  wave1_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  wave2_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  declined_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  -- 候选快照 {providerId: {distanceM, skills}}：服务重启后补推第二波无需重跑匹配
  info_by_id jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'wave1_sent' CHECK (status IN ('wave1_sent', 'wave2_sent')),
  wave2_due_at timestamptz,
  wave1_sent_at timestamptz NOT NULL DEFAULT now(),
  wave2_sent_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT demand_dispatch_waves_demand_uniq UNIQUE (demand_id)
);

CREATE INDEX IF NOT EXISTS demand_dispatch_waves_due_idx
  ON public.demand_dispatch_waves (status, wave2_due_at);

ALTER TABLE public.demand_dispatch_waves ENABLE ROW LEVEL SECURITY;

-- 仅 service_role 管理（应用层鉴权后以服务客户端读写）；其余角色全拒
REVOKE ALL ON public.demand_dispatch_waves FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.demand_dispatch_waves TO service_role;

COMMENT ON TABLE public.demand_dispatch_waves IS '第5批分波次派单持久化：wave1 首推后落行，wave2 经 CAS wave1_sent->wave2_sent 单次发送（定时器/拒单联动/cron 三路同 CAS 防重）';

-- 双在线对齐回填：档案已下线者供给池同步下线（保守 AND 口径，与 matcher 有效在线判定一致）
UPDATE public.provider_categories pc
SET is_online = false
FROM public.profiles p
WHERE p.id = pc.user_id AND p.is_online = false AND pc.is_online = true;
