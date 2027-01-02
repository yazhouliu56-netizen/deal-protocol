-- 小肥肥 AI 管家第 5 切片：记忆蒸馏与长对话折叠字段（对 concierge_workspaces 幂等增列）
-- 继承 20270108 既有全表 RLS 与 service_role 独占权限；折叠只作用于喂给 AI 的上下文窗口，
-- concierge_messages 原消息行全保留不删。
-- 本地用 psql 增量执行并登记历史行；云端须在解冻窗口按文件名顺序在 SQL Editor 手工执行
-- （严禁 --remote / db push / db reset / --include-all），须在 20270110 之后执行。

ALTER TABLE public.concierge_workspaces
  ADD COLUMN IF NOT EXISTS distilled_memory jsonb NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE public.concierge_workspaces
  ADD COLUMN IF NOT EXISTS compacted_summary text NULL;

ALTER TABLE public.concierge_workspaces
  ADD COLUMN IF NOT EXISTS compacted_until_at timestamptz NULL;

COMMENT ON COLUMN public.concierge_workspaces.distilled_memory IS '自动蒸馏的用户非敏感习惯备忘（{id,key,category,summary,source,updatedAt} 数组，上限 20 条）';
COMMENT ON COLUMN public.concierge_workspaces.compacted_summary IS '超过窗口的老对话结构化压缩摘要（仅喂 AI 上下文，不删原消息）';
COMMENT ON COLUMN public.concierge_workspaces.compacted_until_at IS '摘要覆盖到的最晚消息时间';
