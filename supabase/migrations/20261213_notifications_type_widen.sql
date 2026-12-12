-- 13A notifications.type 白名单扩容：现役代码写入的类型（safety/dispute*/cert_review 等）此前不在 CHECK 内，
-- 通知插入被静默拒绝（含订单主链通知失败拖出 500）。扩容为全集，只增不删。
ALTER TABLE public.notifications DROP CONSTRAINT IF EXISTS chk_notification_type;
ALTER TABLE public.notifications ADD CONSTRAINT chk_notification_type
  CHECK (type IN (
    'system', 'order', 'finance', 'arbitration',
    'safety', 'dispute', 'dispute_proposal', 'dispute_resolved',
    'cert_review', 'contract_settled', 'contract_negotiate',
    'match', 'demand_match', 'payment', 'review'
  ));
