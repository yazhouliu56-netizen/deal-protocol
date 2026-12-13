-- 模块5：履约到场核销 + 分期整改 + SLA 默认
-- 1) demands 到场核验列：到达时定位、与目标距离、4 位到场核销码（仅当事方链路可见）
ALTER TABLE public.demands ADD COLUMN IF NOT EXISTS arrival_latitude double precision;
ALTER TABLE public.demands ADD COLUMN IF NOT EXISTS arrival_longitude double precision;
ALTER TABLE public.demands ADD COLUMN IF NOT EXISTS arrival_distance_m double precision;
ALTER TABLE public.demands ADD COLUMN IF NOT EXISTS arrival_code text;

-- 2) milestone 整改回路：退回次数/意见/时间（退回时清 auto_confirm_at 暂停倒计时）
ALTER TABLE public.milestone_schedules ADD COLUMN IF NOT EXISTS revision_count integer NOT NULL DEFAULT 0;
ALTER TABLE public.milestone_schedules ADD COLUMN IF NOT EXISTS revision_comment text;
ALTER TABLE public.milestone_schedules ADD COLUMN IF NOT EXISTS revision_at timestamptz;

-- 3) SLA 默认验收窗：列默认 48h + 存量未终态行回填（自动放款死线从此真实生效）
ALTER TABLE public.milestone_schedules ALTER COLUMN sla_hours SET DEFAULT 48;
UPDATE public.milestone_schedules
SET sla_hours = 48
WHERE sla_hours IS NULL AND status IN ('PENDING', 'HELD');
