-- 20261210: Phase 0 收尾 F-05 本地基线硬化（payments RLS + orders 家族 anon 读收口）
--
-- 背景（docs/AUDIT-2026-12-09.md §2 F-05）：20260917_wild_tables_govern 建 payments
-- 时未开 RLS（anon/authenticated 经 PostgREST 默认授权可读支付台账）；20260823_step2
-- 给 orders/order_state_logs/order_seats/split_records 开了 TO anon,authenticated
-- USING(true) 读策略，前端包内公开 anon key 人手可得，等于匿名可读全部订单/分账。
--
-- 本迁移：
--  1) payments 开 RLS，新增 authenticated「合同当事方读」策略（按 contracts 的
--     customer/provider 与 auth.uid() 对齐）；写入仍走 service_role（webhook 服务端）。
--  2) 删除四张 orders 家族表的 anon 读策略，改为仅 authenticated 可读
--     （过渡口径：仍为全登录用户可读，当事方细粒度策略待后续批次；anon 已切断）。
--
-- 应用方式与 20261210_p2p_anon_lockdown.sql 一致：入仓留痕，云端须 SQL Editor 手工执行。

alter table public.payments enable row level security;

drop policy if exists "payments party read" on public.payments;
create policy "payments party read"
  on public.payments for select to authenticated
  using (
    exists (
      select 1 from public.contracts c
      where c.id = payments.contract_id
        and (c.customer_id = auth.uid() or c.provider_id = auth.uid())
    )
  );

drop policy if exists orders_anon_read on public.orders;
create policy "orders authenticated read"
  on public.orders for select to authenticated using (true);

drop policy if exists state_logs_anon_read on public.order_state_logs;
create policy "order_state_logs authenticated read"
  on public.order_state_logs for select to authenticated using (true);

drop policy if exists seats_anon_read on public.order_seats;
create policy "order_seats authenticated read"
  on public.order_seats for select to authenticated using (true);

drop policy if exists split_records_anon_read on public.split_records;
create policy "split_records authenticated read"
  on public.split_records for select to authenticated using (true);
