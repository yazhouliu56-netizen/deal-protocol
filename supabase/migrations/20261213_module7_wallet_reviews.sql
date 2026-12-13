-- 模块7：提现对账字段 + 收款账号防重 + 评价回复/信用幂等
-- 1) 提现审理留痕：驳回理由 / 打款流水号 / 打款备注 / 决定时间与人
ALTER TABLE public.withdrawal_requests ADD COLUMN IF NOT EXISTS reject_reason text;
ALTER TABLE public.withdrawal_requests ADD COLUMN IF NOT EXISTS payout_ref text;
ALTER TABLE public.withdrawal_requests ADD COLUMN IF NOT EXISTS payout_remark text;
ALTER TABLE public.withdrawal_requests ADD COLUMN IF NOT EXISTS decided_at timestamptz;
ALTER TABLE public.withdrawal_requests ADD COLUMN IF NOT EXISTS decided_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL;

-- 2) 收款账号防重复：先去重（保留最早一条）再加唯一索引
DELETE FROM public.provider_payout_accounts a
USING (
  SELECT id,
         ROW_NUMBER() OVER (PARTITION BY provider_id, channel, account_no ORDER BY created_at ASC) AS rn
  FROM public.provider_payout_accounts
) b
WHERE a.id = b.id AND b.rn > 1;

CREATE UNIQUE INDEX IF NOT EXISTS provider_payout_accounts_unique_idx
  ON public.provider_payout_accounts (provider_id, channel, account_no);

-- 3) 评价统一：被评方回复 + 信用只在揭晓时应用一次（存量已揭晓行视为已应用，防重放）
ALTER TABLE public.order_reviews ADD COLUMN IF NOT EXISTS credit_applied boolean NOT NULL DEFAULT false;
ALTER TABLE public.order_reviews ADD COLUMN IF NOT EXISTS reviewee_reply text;
ALTER TABLE public.order_reviews ADD COLUMN IF NOT EXISTS replied_at timestamptz;
UPDATE public.order_reviews SET credit_applied = true WHERE blind_state = 'revealed';

-- 4) wallet_logs 类型白名单补 withdrawal_fee（提现通道费改记现行账本）
ALTER TABLE public.wallet_logs DROP CONSTRAINT IF EXISTS wallet_logs_type_check;
ALTER TABLE public.wallet_logs ADD CONSTRAINT wallet_logs_type_check
  CHECK (type IN (
    'payout', 'platform_fee', 'withdrawal', 'withdrawal_freeze',
    'split_instruction',
    'MILESTONE_PAYOUT', 'SLA_RELEASE', 'CHECKPOINT_RELEASE',
    'milestone_payout', 'sla_release', 'checkpoint_release',
    'satisfaction_base', 'satisfaction_hold_release',
    'withdrawal_payout', 'withdrawal_refund', 'withdrawal_fee',
    'dispute_settlement', 'REFERRAL_REWARD'
  ));
