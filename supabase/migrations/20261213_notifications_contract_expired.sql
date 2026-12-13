-- 模块3：notifications.type 补 contract_expired（LOCKED 未付超期作废通知用，现行白名单缺此项会静默失败）
ALTER TABLE public.notifications DROP CONSTRAINT IF EXISTS chk_notification_type;
ALTER TABLE public.notifications ADD CONSTRAINT chk_notification_type
  CHECK (type IN (
    'system', 'order', 'finance', 'arbitration',
    'safety', 'dispute', 'dispute_proposal', 'dispute_resolved',
    'cert_review', 'contract_settled', 'contract_negotiate', 'contract_expired',
    'match', 'demand_match', 'payment', 'review'
  ));
