-- 模块6：通知深链与分类元数据（老数据兼容：新列可空/默认）
ALTER TABLE public.notifications ADD COLUMN IF NOT EXISTS link_url text;
ALTER TABLE public.notifications ADD COLUMN IF NOT EXISTS metadata jsonb NOT NULL DEFAULT '{}'::jsonb;

CREATE INDEX IF NOT EXISTS idx_notifications_user_created
  ON public.notifications (user_id, created_at DESC);
