-- 20261211: split_records.order_no 外键摘除（3B 冒烟实测 SPLIT_FAILED）
-- order_no 外键指向遗留 orders(order_no) 短号表，而合同流终局结算写入的是
-- contracts.id（UUID），插入必撞 23503。order_no 现行语义为统一订单引用
-- （orders 流写 wave 号、合同流写合同 id），与 wallet_logs.order_id 同处理：
-- 摘除外键，引用一致性由应用层写入纪律保证。text 列宽已由前一迁移放宽。
-- 本地已执行；云端须同步执行（无此约束的环境为无操作）。

alter table public.split_records drop constraint if exists split_records_order_no_fkey;
