-- 20261211: wallet_logs.order_id 外键摘除（3B 冒烟实测放款必失败）
--
-- 实测：wallet_logs_order_id_fkey REFERENCES demands(id)，但现行全部写入方
-- （milestone/rows、contract/satisfaction、contract/refund、sla-enforcer 等）
-- 写入的 order_id 混装合同 id 与订单 id——分期放款插入 milestone_payout 时
-- 必撞外键 23503，LEDGER_FAILED。列语义在代码中已统一为“统一订单引用”
-- （幂等预查均按写入值自洽），外键与语义不符，予以摘除；
-- provider_id 外键保留（写入方恒为 profiles id，自洽）。
-- 本地已执行；云端须同步执行（云端若无此约束则为无操作）。

alter table public.wallet_logs drop constraint if exists wallet_logs_order_id_fkey;

comment on column public.wallet_logs.order_id is '统一订单引用：合同流写入 contracts.id，订单流写入 demands/orders id（应用层自洽，无外键）';
