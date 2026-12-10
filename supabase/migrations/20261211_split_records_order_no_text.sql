-- 20261211: split_records.order_no 放宽为 text（3B 冒烟实测 SPLIT_FAILED）
-- order_no 建表为 varchar(32)（遗留 orders.order_no 短号语义），而合同流写入
-- 的是 contracts.id（36 位 UUID），终局结算插入必撞长度上限。
-- order_no 在现行代码中是统一订单引用（orders 流写 wave 号、合同流写合同 id），
-- 改为 text 不丢任何约束语义（无外键）。out_order_no 同步放宽防长尾。
-- 本地已执行；云端须同步执行。

alter table public.split_records alter column order_no type text;
alter table public.split_records alter column out_order_no type text;
