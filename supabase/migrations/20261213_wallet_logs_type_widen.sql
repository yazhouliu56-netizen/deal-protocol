-- 13A wallet_logs.type 白名单扩容：补齐 3B/13A 实际在用的入账类型（satisfaction_*/withdrawal_*/dispute_settlement）。
-- 背景：20260906 迁移后的 CHECK 不含 satisfaction_base 等现役类型，本地库手工演进与迁移文件不一致，
-- dispute_settlement 写入会被拒（respond-proposal 500 实证）。本迁移把现役全集一次对齐（只增不删）。
ALTER TABLE public.wallet_logs DROP CONSTRAINT IF EXISTS wallet_logs_type_check;
ALTER TABLE public.wallet_logs ADD CONSTRAINT wallet_logs_type_check
  CHECK (type IN (
    'payout', 'platform_fee', 'withdrawal', 'withdrawal_freeze',
    'split_instruction',
    'MILESTONE_PAYOUT', 'SLA_RELEASE', 'CHECKPOINT_RELEASE',
    'milestone_payout', 'sla_release', 'checkpoint_release',
    'satisfaction_base', 'satisfaction_hold_release',
    'withdrawal_payout', 'withdrawal_refund',
    'dispute_settlement', 'REFERRAL_REWARD'
  ));
