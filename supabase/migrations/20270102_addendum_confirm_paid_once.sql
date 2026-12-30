-- 20270102: 增项真支付原子确认（全站重整第 2B 批）
-- 内容：
-- 1) 自保补齐 payments.addendum_id（20270101 预留列）与 contract_addendums 状态机含 accepted_unpaid；
-- 2) 安全去重后建局部唯一索引：同一 addendum_id 至多一笔 SUCCEEDED 付款；
-- 3) confirm_addendum_paid_once：单事务锁增项行+合同行，把 PENDING 台账翻 SUCCEEDED、
--    原子递增合同总额（库内现值 + total_extra_yuan）及最大 step 末期行金额，增项翻 accepted_paid；
--    金额恒以库内 total_extra_yuan 为准（p_paid_cents 仅作回调金额核对入参，不一致即拒绝）；
--    幂等：已 paid 直接返回 already_confirmed，绝不重加合同额。仅 service_role 可执行。
-- 云端执行顺序：20270101 之后按文件名序在 SQL Editor 或 db-migration.yml 执行；严禁裸 db push。

alter table public.payments add column if not exists addendum_id uuid
  references public.contract_addendums(id) on delete set null;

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

-- 同一增项单至多一笔成功付款：先保留最早成功行清理重复（本地预检零命中，云端兜底）
delete from public.payments a
using public.payments b
where a.ctid > b.ctid
  and a.addendum_id is not null and a.addendum_id = b.addendum_id
  and a.status = 'SUCCEEDED' and b.status = 'SUCCEEDED';

create unique index if not exists payments_addendum_succeeded_uq
  on public.payments (addendum_id)
  where addendum_id is not null and status = 'SUCCEEDED';

create or replace function public.confirm_addendum_paid_once(
  p_addendum_id uuid,
  p_payment_id uuid,
  p_channel text,
  p_provider_payment_id text,
  p_paid_cents bigint
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_add record;
  v_contract record;
  v_payment record;
  v_total_cents bigint;
  v_new_amount numeric;
begin
  select * into v_add from public.contract_addendums where id = p_addendum_id for update;
  if not found then
    return jsonb_build_object('confirmed', false, 'already_confirmed', false, 'reason', 'addendum_not_found',
      'contract_id', null, 'addendum_id', p_addendum_id, 'total_cents', 0, 'new_contract_amount_cents', 0);
  end if;

  if v_add.status = 'accepted_paid' then
    select amount into v_new_amount from public.contracts where id = v_add.contract_id;
    return jsonb_build_object('confirmed', true, 'already_confirmed', true, 'reason', 'already_confirmed',
      'contract_id', v_add.contract_id, 'addendum_id', p_addendum_id,
      'total_cents', round(coalesce(v_add.total_extra_yuan, 0) * 100)::bigint,
      'new_contract_amount_cents', round(coalesce(v_new_amount, 0) * 100)::bigint);
  end if;

  if v_add.status <> 'accepted_unpaid' then
    return jsonb_build_object('confirmed', false, 'already_confirmed', false, 'reason', 'unexpected_status',
      'contract_id', v_add.contract_id, 'addendum_id', p_addendum_id,
      'total_cents', round(coalesce(v_add.total_extra_yuan, 0) * 100)::bigint, 'new_contract_amount_cents', 0);
  end if;

  select * into v_contract from public.contracts where id = v_add.contract_id for update;
  if not found then
    return jsonb_build_object('confirmed', false, 'already_confirmed', false, 'reason', 'contract_not_found',
      'contract_id', v_add.contract_id, 'addendum_id', p_addendum_id, 'total_cents', 0, 'new_contract_amount_cents', 0);
  end if;
  if coalesce(v_contract.fund_status, '') <> 'HELD' then
    return jsonb_build_object('confirmed', false, 'already_confirmed', false, 'reason', 'contract_not_held',
      'contract_id', v_add.contract_id, 'addendum_id', p_addendum_id,
      'total_cents', round(coalesce(v_add.total_extra_yuan, 0) * 100)::bigint, 'new_contract_amount_cents', 0);
  end if;

  v_total_cents := round(coalesce(v_add.total_extra_yuan, 0) * 100)::bigint;
  if v_total_cents <= 0 then
    return jsonb_build_object('confirmed', false, 'already_confirmed', false, 'reason', 'invalid_total',
      'contract_id', v_add.contract_id, 'addendum_id', p_addendum_id, 'total_cents', v_total_cents, 'new_contract_amount_cents', 0);
  end if;
  if p_paid_cents is not null and p_paid_cents <> v_total_cents then
    return jsonb_build_object('confirmed', false, 'already_confirmed', false, 'reason', 'amount_mismatch',
      'contract_id', v_add.contract_id, 'addendum_id', p_addendum_id, 'total_cents', v_total_cents, 'new_contract_amount_cents', 0);
  end if;

  if exists (
    select 1 from public.payments
    where addendum_id = p_addendum_id and status = 'SUCCEEDED'
      and (p_payment_id is null or id <> p_payment_id)
  ) then
    return jsonb_build_object('confirmed', false, 'already_confirmed', false, 'reason', 'duplicate_succeeded',
      'contract_id', v_add.contract_id, 'addendum_id', p_addendum_id, 'total_cents', v_total_cents, 'new_contract_amount_cents', 0);
  end if;

  if p_payment_id is not null then
    select * into v_payment from public.payments where id = p_payment_id for update;
    if not found then
      return jsonb_build_object('confirmed', false, 'already_confirmed', false, 'reason', 'payment_not_found',
        'contract_id', v_add.contract_id, 'addendum_id', p_addendum_id, 'total_cents', v_total_cents, 'new_contract_amount_cents', 0);
    end if;
    if v_payment.contract_id <> v_add.contract_id then
      return jsonb_build_object('confirmed', false, 'already_confirmed', false, 'reason', 'payment_contract_mismatch',
        'contract_id', v_add.contract_id, 'addendum_id', p_addendum_id, 'total_cents', v_total_cents, 'new_contract_amount_cents', 0);
    end if;
    if v_payment.addendum_id is not null and v_payment.addendum_id <> p_addendum_id then
      return jsonb_build_object('confirmed', false, 'already_confirmed', false, 'reason', 'payment_addendum_mismatch',
        'contract_id', v_add.contract_id, 'addendum_id', p_addendum_id, 'total_cents', v_total_cents, 'new_contract_amount_cents', 0);
    end if;
    if round(coalesce(v_payment.amount, 0) * 100)::bigint <> v_total_cents then
      return jsonb_build_object('confirmed', false, 'already_confirmed', false, 'reason', 'payment_amount_mismatch',
        'contract_id', v_add.contract_id, 'addendum_id', p_addendum_id, 'total_cents', v_total_cents, 'new_contract_amount_cents', 0);
    end if;
    if v_payment.status = 'SUCCEEDED' then
      return jsonb_build_object('confirmed', false, 'already_confirmed', false, 'reason', 'payment_already_succeeded_unconfirmed',
        'contract_id', v_add.contract_id, 'addendum_id', p_addendum_id, 'total_cents', v_total_cents, 'new_contract_amount_cents', 0);
    end if;
    if v_payment.status <> 'PENDING' then
      return jsonb_build_object('confirmed', false, 'already_confirmed', false, 'reason', 'payment_not_pending',
        'contract_id', v_add.contract_id, 'addendum_id', p_addendum_id, 'total_cents', v_total_cents, 'new_contract_amount_cents', 0);
    end if;
    update public.payments
      set status = 'SUCCEEDED',
          addendum_id = p_addendum_id,
          channel = coalesce(nullif(p_channel, ''), channel),
          provider = coalesce(nullif(p_channel, ''), provider),
          provider_payment_id = coalesce(nullif(p_provider_payment_id, ''), provider_payment_id)
      where id = p_payment_id;
  else
    insert into public.payments (contract_id, channel, amount, status, provider, provider_payment_id, addendum_id)
    values (
      v_add.contract_id,
      coalesce(nullif(p_channel, ''), 'mock'),
      v_add.total_extra_yuan,
      'SUCCEEDED',
      coalesce(nullif(p_channel, ''), 'mock'),
      nullif(p_provider_payment_id, ''),
      p_addendum_id
    );
  end if;

  -- 最大 step 末期行原子增额（保留原语义：无分期行时跳过，合同额即权威）
  update public.milestone_schedules
    set amount = amount + v_add.total_extra_yuan
    where id = (
      select id from public.milestone_schedules
      where contract_id = v_add.contract_id
      order by step_number desc
      limit 1
      for update
    );

  update public.contracts
    set amount = amount + v_add.total_extra_yuan
    where id = v_add.contract_id
    returning amount into v_new_amount;

  update public.contract_addendums
    set status = 'accepted_paid', resolved_at = now()
    where id = p_addendum_id;

  return jsonb_build_object('confirmed', true, 'already_confirmed', false, 'reason', 'ok',
    'contract_id', v_add.contract_id, 'addendum_id', p_addendum_id,
    'total_cents', v_total_cents,
    'new_contract_amount_cents', round(coalesce(v_new_amount, 0) * 100)::bigint);
end $$;

revoke all on function public.confirm_addendum_paid_once(uuid, uuid, text, text, bigint) from public, anon, authenticated;
grant execute on function public.confirm_addendum_paid_once(uuid, uuid, text, text, bigint) to service_role;
