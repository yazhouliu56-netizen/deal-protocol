-- 20270101: 资金主链原子化与台账幂等（全站重整第 2A 批）
-- 内容：
-- 1) 历史重复行安全清理（保留最早/最优行）后建幂等唯一约束：
--    payments (channel, provider_payment_id) 局部唯一（既有索引名复用）、
--    commission_ledger_entries (contract_id, source_type, source_id, ledger_kind)、
--    milestone_schedules (contract_id, step_number)、wallet_logs.idempotency_key 局部唯一。
-- 2) 第 2B 批预备：payments.addendum_id 外键+索引；contract_addendums 状态支持 accepted_unpaid。
-- 3) 原子 RPC（SECURITY DEFINER，仅 service_role 可执行）：
--    credit_wallet_once / debit_wallet_once（行锁+幂等键+流水同事务）、
--    release_milestone_row_once（翻行状态+入账+流水单事务）、
--    cancel_held_contract_once（合同作废+补偿入账单事务）、
--    accrue_commission_saved_once（¥150 月封顶锁行累计+标记幂等）。
-- 4) wallet_logs.type 白名单增补 cancel_compensation / REFUND / DISPUTE_REFUND / GUARANTEE_DEDUCTION。
-- 云端执行顺序：本文件为 20261231 之后，按文件名序在 SQL Editor 或 db-migration.yml 执行；严禁裸 db push。

-- ---------------------------------------------------------------------------
-- 1) 去重 + 唯一约束
-- ---------------------------------------------------------------------------
delete from public.payments a
using public.payments b
where a.ctid > b.ctid
  and a.channel = b.channel
  and a.provider_payment_id is not null and a.provider_payment_id <> ''
  and b.provider_payment_id is not null and b.provider_payment_id <> ''
  and a.provider_payment_id = b.provider_payment_id;

create unique index if not exists payments_channel_trade_uq
  on public.payments (channel, provider_payment_id)
  where provider_payment_id is not null and provider_payment_id <> '';

delete from public.commission_ledger_entries a
using public.commission_ledger_entries b
where a.ctid > b.ctid
  and a.contract_id = b.contract_id
  and a.source_type = b.source_type
  and a.source_id is not distinct from b.source_id
  and a.ledger_kind = b.ledger_kind;

create unique index if not exists commission_ledger_entries_idem_uq
  on public.commission_ledger_entries (contract_id, source_type, source_id, ledger_kind);

delete from public.milestone_schedules a
using public.milestone_schedules b
where a.contract_id = b.contract_id
  and a.step_number = b.step_number
  and (
    case a.status when 'RELEASED' then 0 when 'SUBMITTED' then 1 when 'HELD' then 2 when 'PENDING' then 3 when 'REFUNDED' then 4 else 5 end
    > case b.status when 'RELEASED' then 0 when 'SUBMITTED' then 1 when 'HELD' then 2 when 'PENDING' then 3 when 'REFUNDED' then 4 else 5 end
    or (
      case a.status when 'RELEASED' then 0 when 'SUBMITTED' then 1 when 'HELD' then 2 when 'PENDING' then 3 when 'REFUNDED' then 4 else 5 end
      =
      case b.status when 'RELEASED' then 0 when 'SUBMITTED' then 1 when 'HELD' then 2 when 'PENDING' then 3 when 'REFUNDED' then 4 else 5 end
      and a.created_at > b.created_at
    )
  );

create unique index if not exists milestone_schedules_contract_step_uq
  on public.milestone_schedules (contract_id, step_number);

alter table public.wallet_logs add column if not exists idempotency_key text;

create unique index if not exists wallet_logs_idempotency_key_uq
  on public.wallet_logs (idempotency_key)
  where idempotency_key is not null;

-- wallet_logs.type 白名单增补（重建 CHECK：既有全集 + 本批新类型）
do $$
declare r record;
begin
  for r in
    select conname from pg_constraint
    where conrelid = 'public.wallet_logs'::regclass and contype = 'c'
      and pg_get_constraintdef(oid) like '%milestone_payout%'
  loop
    execute format('alter table public.wallet_logs drop constraint %I', r.conname);
  end loop;
end $$;

alter table public.wallet_logs add constraint wallet_logs_type_check
  check (type = ANY (ARRAY[
    'payout','platform_fee','withdrawal','withdrawal_freeze','split_instruction',
    'MILESTONE_PAYOUT','SLA_RELEASE','CHECKPOINT_RELEASE','milestone_payout','sla_release','checkpoint_release',
    'satisfaction_base','satisfaction_hold_release','withdrawal_payout','withdrawal_refund','withdrawal_fee',
    'dispute_settlement','REFERRAL_REWARD','quality_bonus','inspection_fee','buddy_deposit_refund','voucher_subsidy',
    'buddy_deposit_forfeit','partner_split','perf_incentive','demand_feedback','goodwill_compensation',
    'cancel_compensation','REFUND','DISPUTE_REFUND','GUARANTEE_DEDUCTION'
  ]));

-- ---------------------------------------------------------------------------
-- 2) 第 2B 批预备：增项待付
-- ---------------------------------------------------------------------------
alter table public.payments add column if not exists addendum_id uuid
  references public.contract_addendums(id) on delete set null;
create index if not exists idx_payments_addendum on public.payments (addendum_id);

do $$
declare r record;
begin
  for r in
    select conname from pg_constraint
    where conrelid = 'public.contract_addendums'::regclass and contype = 'c'
      and pg_get_constraintdef(oid) like '%accepted_paid%'
  loop
    execute format('alter table public.contract_addendums drop constraint %I', r.conname);
  end loop;
end $$;

alter table public.contract_addendums add constraint contract_addendums_status_check
  check (status in ('pending', 'accepted_unpaid', 'accepted_paid', 'declined_inspection_settled', 'rejected'));

-- ---------------------------------------------------------------------------
-- 3) 原子 RPC（仅 service_role）
-- ---------------------------------------------------------------------------
create or replace function public.credit_wallet_once(
  p_provider_id uuid, p_cents bigint, p_type text, p_order_id uuid, p_description text, p_idempotency_key text
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_cents is null or p_cents <= 0 then return false; end if;
  insert into public.provider_wallets (provider_id, balance) values (p_provider_id, 0)
    on conflict (provider_id) do nothing;
  perform 1 from public.provider_wallets where provider_id = p_provider_id for update;
  if p_idempotency_key is not null and exists (
    select 1 from public.wallet_logs where idempotency_key = p_idempotency_key
  ) then
    return false;
  end if;
  update public.provider_wallets
    set balance = balance + (p_cents::numeric / 100), updated_at = now()
    where provider_id = p_provider_id;
  insert into public.wallet_logs (provider_id, amount, type, order_id, description, idempotency_key)
    values (p_provider_id, p_cents::numeric / 100, p_type, p_order_id, p_description, p_idempotency_key);
  return true;
end $$;

create or replace function public.debit_wallet_once(
  p_provider_id uuid, p_cents bigint, p_type text, p_order_id uuid, p_description text, p_idempotency_key text
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare v_balance numeric;
begin
  if p_cents is null or p_cents <= 0 then return false; end if;
  insert into public.provider_wallets (provider_id, balance) values (p_provider_id, 0)
    on conflict (provider_id) do nothing;
  select balance into v_balance from public.provider_wallets where provider_id = p_provider_id for update;
  if p_idempotency_key is not null and exists (
    select 1 from public.wallet_logs where idempotency_key = p_idempotency_key
  ) then
    return false;
  end if;
  if v_balance is null or (v_balance * 100) < p_cents then return false; end if;
  update public.provider_wallets
    set balance = balance - (p_cents::numeric / 100), updated_at = now()
    where provider_id = p_provider_id;
  insert into public.wallet_logs (provider_id, amount, type, order_id, description, idempotency_key)
    values (p_provider_id, -(p_cents::numeric / 100), p_type, p_order_id, p_description, p_idempotency_key);
  return true;
end $$;

create or replace function public.release_milestone_row_once(
  p_row_id uuid, p_provider_id uuid, p_net_cents bigint, p_marker text, p_description text, p_type text, p_now timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare v_row record; v_balance numeric;
begin
  select * into v_row from public.milestone_schedules where id = p_row_id for update;
  if not found then return jsonb_build_object('credited', false, 'reason', 'not_found', 'balance_after_cents', 0); end if;
  if v_row.status = 'RELEASED' then
    return jsonb_build_object('credited', false, 'reason', 'already_released', 'balance_after_cents', 0);
  end if;
  if exists (select 1 from public.wallet_logs where idempotency_key = p_marker) then
    update public.milestone_schedules set status = 'RELEASED', confirmed_at = p_now where id = p_row_id;
    return jsonb_build_object('credited', false, 'reason', 'already_credited', 'balance_after_cents', 0);
  end if;
  insert into public.provider_wallets (provider_id, balance) values (p_provider_id, 0)
    on conflict (provider_id) do nothing;
  select balance into v_balance from public.provider_wallets where provider_id = p_provider_id for update;
  update public.provider_wallets
    set balance = balance + (p_net_cents::numeric / 100), updated_at = p_now
    where provider_id = p_provider_id
    returning balance into v_balance;
  insert into public.wallet_logs (provider_id, amount, type, order_id, description, idempotency_key)
    values (p_provider_id, p_net_cents::numeric / 100, p_type, v_row.contract_id, p_description, p_marker);
  update public.milestone_schedules set status = 'RELEASED', confirmed_at = p_now where id = p_row_id;
  return jsonb_build_object('credited', true, 'reason', 'ok', 'balance_after_cents', round(v_balance * 100)::bigint);
end $$;

create or replace function public.cancel_held_contract_once(
  p_contract_id uuid, p_provider_id uuid, p_comp_cents bigint, p_marker text, p_description text
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare v_status text;
begin
  select fund_status into v_status from public.contracts where id = p_contract_id for update;
  if not found or v_status <> 'HELD' then return false; end if;
  if p_comp_cents > 0 and not exists (
    select 1 from public.wallet_logs where idempotency_key = p_marker
  ) then
    insert into public.provider_wallets (provider_id, balance) values (p_provider_id, 0)
      on conflict (provider_id) do nothing;
    perform 1 from public.provider_wallets where provider_id = p_provider_id for update;
    update public.provider_wallets
      set balance = balance + (p_comp_cents::numeric / 100), updated_at = now()
      where provider_id = p_provider_id;
    insert into public.wallet_logs (provider_id, amount, type, order_id, description, idempotency_key)
      values (p_provider_id, p_comp_cents::numeric / 100, 'cancel_compensation', p_contract_id, p_description, p_marker);
  end if;
  update public.contracts set fund_status = 'CANCELLED', negotiation_status = 'VOIDED' where id = p_contract_id;
  return true;
end $$;

create table if not exists public.commission_save_accruals (
  marker text primary key,
  user_id uuid not null,
  cents integer not null,
  created_at timestamptz not null default now()
);
alter table public.commission_save_accruals enable row level security;

create or replace function public.accrue_commission_saved_once(
  p_user_id uuid, p_cents bigint, p_marker text
)
returns bigint
language plpgsql
security definer
set search_path = public
as $$
declare v_existing integer; v_saved numeric; v_started timestamptz; v_effective_cents bigint; v_allowed bigint;
begin
  select cents into v_existing from public.commission_save_accruals where marker = p_marker;
  if found then return v_existing::bigint; end if;
  if p_cents is null or p_cents <= 0 then return 0; end if;
  select monthly_commission_saved_yuan, started_at into v_saved, v_started
    from public.user_memberships where user_id = p_user_id for update;
  if not found then return 0; end if;
  v_effective_cents := case
    when v_started is not null and v_started >= ((date_trunc('month', now() at time zone 'UTC')) at time zone 'UTC')
    then round(coalesce(v_saved, 0) * 100)::bigint else 0 end;
  v_allowed := least(p_cents, greatest(0::bigint, 15000::bigint - v_effective_cents));
  if v_allowed > 0 then
    update public.user_memberships
      set monthly_commission_saved_yuan = (v_effective_cents + v_allowed)::numeric / 100
      where user_id = p_user_id;
  end if;
  insert into public.commission_save_accruals (marker, user_id, cents) values (p_marker, p_user_id, v_allowed)
    on conflict (marker) do nothing;
  return v_allowed;
end $$;

revoke all on function public.credit_wallet_once(uuid, bigint, text, uuid, text, text) from public, anon, authenticated;
grant execute on function public.credit_wallet_once(uuid, bigint, text, uuid, text, text) to service_role;
revoke all on function public.debit_wallet_once(uuid, bigint, text, uuid, text, text) from public, anon, authenticated;
grant execute on function public.debit_wallet_once(uuid, bigint, text, uuid, text, text) to service_role;
revoke all on function public.release_milestone_row_once(uuid, uuid, bigint, text, text, text, timestamptz) from public, anon, authenticated;
grant execute on function public.release_milestone_row_once(uuid, uuid, bigint, text, text, text, timestamptz) to service_role;
revoke all on function public.cancel_held_contract_once(uuid, uuid, bigint, text, text) from public, anon, authenticated;
grant execute on function public.cancel_held_contract_once(uuid, uuid, bigint, text, text) to service_role;
revoke all on function public.accrue_commission_saved_once(uuid, bigint, text) from public, anon, authenticated;
grant execute on function public.accrue_commission_saved_once(uuid, bigint, text) to service_role;
