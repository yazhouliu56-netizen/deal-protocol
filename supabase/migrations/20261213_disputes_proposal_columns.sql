-- 13A 争议两阶段协商和解列（disputes 主表增量）：提议比例/金额/理由/状态/过期 + AI 小法官建议留痕。
-- disputes 表 RLS 已在 20260824 迁移中 ENABLE（零策略 service-only），本迁移只加列不改姿态。
ALTER TABLE public.disputes
  ADD COLUMN IF NOT EXISTS proposal_ratio NUMERIC,
  ADD COLUMN IF NOT EXISTS proposal_amount NUMERIC,
  ADD COLUMN IF NOT EXISTS proposal_reason TEXT,
  ADD COLUMN IF NOT EXISTS proposal_by VARCHAR(64),
  ADD COLUMN IF NOT EXISTS proposal_status VARCHAR(16),
  ADD COLUMN IF NOT EXISTS proposal_expires_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS ai_suggested_ratio NUMERIC,
  ADD COLUMN IF NOT EXISTS ai_rationale TEXT;

CREATE INDEX IF NOT EXISTS idx_disputes_proposal_status ON public.disputes (proposal_status);
