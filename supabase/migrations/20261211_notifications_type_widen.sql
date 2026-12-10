-- 20261211: notifications.type CHECK 白名单扩宽（3B 冒烟实测新类型插入被拒）
--
-- 原约束仅允许 system/order/finance/arbitration 四类；而在用写入方还包括
-- pay（webhooks/notify 既有）、safety（接单安全包）、sos_alert（SOS 服务）
-- 与 3B 新增 demand_match/contract_negotiate/contract_expired/contract_settled/payment。
-- 这些插入此前要么静默丢失要么被吞，现一次性扩宽对齐代码现实账本。
-- 本地已执行；云端须同步执行。

alter table public.notifications drop constraint if exists chk_notification_type;
alter table public.notifications add constraint chk_notification_type
  check (type in (
    'system', 'order', 'finance', 'arbitration',
    'pay', 'payment',
    'safety', 'sos_alert',
    'demand_match', 'contract_negotiate', 'contract_expired', 'contract_settled'
  ));
