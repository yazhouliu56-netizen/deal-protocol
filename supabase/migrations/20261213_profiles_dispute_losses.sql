-- 模块1 补列：profiles.dispute_losses（信任名片与旧 /api/user/[id] 均引用，本地/云端实际缺席导致整查 42703→404）
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS dispute_losses integer NOT NULL DEFAULT 0;
