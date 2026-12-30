-- 20270103: 安灯硬冻结 + 双确认恢复 + 小额自赔单事务转账（全站重整第 3 批）
-- 内容：
-- 1) contract_pause_events 增恢复确认列（请求人/请求时刻/恢复确认人）；
-- 2) pause_contract_once：锁合同行单事务插暂停事件并打 paused_at（无 CAS 竞态双暂停）；
-- 3) resume_contract_once：发起人只能请求恢复（awaiting_confirm 不清戳）、对方确认或管理员才真正恢复，
--    恢复时按暂停时长原子顺延三时钟（milestone auto_confirm_at / contracts.auto_complete_at / stage_entered_at）；
-- 4) goodwill_transfer_once：小额自赔单事务（pending CAS 等价行锁 → 扣服务方钱包（余额不足拒绝、绝不负扣）
--    → 入买家钱包 → 双 wallet_logs（幂等键 goodwill:{id}:out/in）→ 翻 accepted/transferred_at）。
--    accept 模式强制合同 HELD 且接受落 accepted（余额不足仅 deferred 不假转账）；settle 模式供结算钩子补转。
-- 仅 service_role 可执行。云端须在 20270101/20270102 之后按文件名序执行；严禁裸 db push。

alter table public.contract_pause_events add column if not exists resume_requested_by uuid;
alter table public.contract_pause_events add column if not exists resume_requested_at timestamptz;
alter table public.contract_pause_events add column if not exists resumed_by uuid;

create or replace function public.pause_contract_once(
  p_contract_id uuid, p_user_id uuid, p_reason text, p_photo_url text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_contract record;
  v_now timestamptz := now();
  v_event_id uuid;
begin
  select * into v_contract from public.contracts where id = p_contract_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'contract_not_found', 'event_id', null, 'paused_at', null);
  end if;
  if v_contract.fund_status is distinct from 'HELD' then
    return jsonb_build_object('ok', false, 'reason', 'not_held', 'event_id', null, 'paused_at', null);
  end if;
  if v_contract.paused_at is not null then
    return jsonb_build_object('ok', false, 'reason', 'already_paused', 'event_id', null, 'paused_at', v_contract.paused_at);
  end if;
  insert into public.contract_pause_events (contract_id, initiated_by, reason, photo_url, status, paused_at)
  values (p_contract_id, p_user_id, coalesce(p_reason, ''), p_photo_url, 'paused', v_now)
  returning id into v_event_id;
  update public.contracts set paused_at = v_now where id = p_contract_id;
  return jsonb_build_object('ok', true, 'reason', 'ok', 'state', 'paused', 'event_id', v_event_id, 'paused_at', v_now);
end $$;

create or replace function public.resume_contract_once(
  p_contract_id uuid, p_user_id uuid, p_is_admin boolean
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_contract record;
  v_event record;
  v_now timestamptz := now();
  v_pause_ms bigint;
  v_minutes int;
  v_shift interval;
begin
  select * into v_contract from public.contracts where id = p_contract_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'contract_not_found', 'state', null, 'pause_minutes', 0, 'resumed_at', null);
  end if;
  if v_contract.fund_status is distinct from 'HELD' then
    return jsonb_build_object('ok', false, 'reason', 'not_held', 'state', null, 'pause_minutes', 0, 'resumed_at', null);
  end if;
  if v_contract.paused_at is null then
    return jsonb_build_object('ok', false, 'reason', 'not_paused', 'state', null, 'pause_minutes', 0, 'resumed_at', null);
  end if;
  select * into v_event from public.contract_pause_events
   where contract_id = p_contract_id and status = 'paused'
   order by paused_at desc limit 1 for update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'no_active_event', 'state', null, 'pause_minutes', 0, 'resumed_at', null);
  end if;

  -- 发起人单方不能恢复：只登记恢复请求，等待对方确认（或管理员强恢复）。
  if not coalesce(p_is_admin, false) then
    if p_user_id is distinct from v_contract.customer_id and p_user_id is distinct from v_contract.provider_id then
      return jsonb_build_object('ok', false, 'reason', 'forbidden', 'state', null, 'pause_minutes', 0, 'resumed_at', null);
    end if;
    if p_user_id = v_event.initiated_by then
      if v_event.resume_requested_by is null then
        update public.contract_pause_events
           set resume_requested_by = p_user_id, resume_requested_at = v_now
         where id = v_event.id;
      end if;
      return jsonb_build_object('ok', true, 'reason', 'awaiting_confirm', 'state', 'awaiting_confirm',
        'pause_minutes', 0, 'resumed_at', null, 'event_id', v_event.id);
    end if;
  end if;

  -- 对方确认 / 管理员恢复：清戳并按暂停时长顺延三时钟（SLA stage_entered_at 一并后移，防误判违约）。
  v_pause_ms := round(extract(epoch from (v_now - coalesce(v_event.paused_at, v_contract.paused_at))) * 1000)::bigint;
  if v_pause_ms < 0 then v_pause_ms := 0; end if;
  v_minutes := (v_pause_ms / 60000)::int;
  v_shift := v_pause_ms * interval '1 millisecond';

  update public.milestone_schedules
     set auto_confirm_at = auto_confirm_at + v_shift
   where contract_id = p_contract_id and status = 'SUBMITTED' and auto_confirm_at is not null;
  update public.contracts
     set paused_at = null,
         auto_complete_at = case when auto_complete_at is null then null else auto_complete_at + v_shift end,
         stage_entered_at = case when stage_entered_at is null then null else stage_entered_at + v_shift end
   where id = p_contract_id;
  update public.contract_pause_events
     set status = 'resumed', resumed_at = v_now, resumed_by = p_user_id, pause_minutes = v_minutes
   where id = v_event.id;

  return jsonb_build_object('ok', true, 'reason', 'ok', 'state', 'resumed',
    'pause_minutes', v_minutes, 'resumed_at', v_now, 'event_id', v_event.id);
end $$;

create or replace function public.goodwill_transfer_once(
  p_goodwill_id uuid, p_cents bigint, p_mode text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_g record;
  v_contract_fund text;
  v_cents bigint;
  v_now timestamptz := now();
  v_provider_balance numeric;
  v_customer_balance numeric;
  r record;
begin
  select * into v_g from public.provider_goodwill_compensations where id = p_goodwill_id for update;
  if not found then
    return jsonb_build_object('transferred', false, 'reason', 'not_found', 'status', null, 'amount_cents', 0);
  end if;
  v_cents := round(coalesce(v_g.amount_yuan, 0) * 100)::bigint;
  if p_cents is not null and p_cents <> v_cents then
    return jsonb_build_object('transferred', false, 'reason', 'amount_mismatch', 'status', v_g.status, 'amount_cents', v_cents);
  end if;
  if v_g.transferred_at is not null then
    return jsonb_build_object('transferred', true, 'reason', 'already_transferred', 'status', v_g.status, 'amount_cents', v_cents);
  end if;

  if p_mode = 'accept' then
    if v_g.status = 'accepted' then
      return jsonb_build_object('transferred', false, 'reason', 'already_accepted_untransferred', 'status', 'accepted', 'amount_cents', v_cents);
    end if;
    if v_g.status <> 'pending' then
      return jsonb_build_object('transferred', false, 'reason', 'unexpected_status', 'status', v_g.status, 'amount_cents', v_cents);
    end if;
    select fund_status into v_contract_fund from public.contracts where id = v_g.contract_id;
    if v_contract_fund is distinct from 'HELD' then
      return jsonb_build_object('transferred', false, 'reason', 'contract_not_held', 'status', v_g.status, 'amount_cents', v_cents);
    end if;
  elsif p_mode = 'settle' then
    if v_g.status <> 'accepted' then
      return jsonb_build_object('transferred', false, 'reason', 'unexpected_status', 'status', v_g.status, 'amount_cents', v_cents);
    end if;
  else
    return jsonb_build_object('transferred', false, 'reason', 'invalid_mode', 'status', v_g.status, 'amount_cents', v_cents);
  end if;

  insert into public.provider_wallets (provider_id, balance)
  values (v_g.provider_id, 0), (v_g.customer_id, 0)
  on conflict (provider_id) do nothing;

  -- 双钱包按 provider_id 升序加锁（防死锁），再判余额：不足绝不负扣。
  for r in
    select provider_id, balance from public.provider_wallets
     where provider_id in (v_g.provider_id, v_g.customer_id)
     order by provider_id for update
  loop
    if r.provider_id = v_g.provider_id then v_provider_balance := r.balance; end if;
    if r.provider_id = v_g.customer_id then v_customer_balance := r.balance; end if;
  end loop;

  if v_provider_balance is null or (v_provider_balance * 100) < v_cents then
    if p_mode = 'accept' then
      update public.provider_goodwill_compensations
         set status = 'accepted', responded_at = coalesce(responded_at, v_now)
       where id = p_goodwill_id;
    end if;
    return jsonb_build_object('transferred', false, 'reason', 'insufficient_balance', 'status', 'accepted', 'amount_cents', v_cents);
  end if;

  update public.provider_wallets
     set balance = balance - (v_cents::numeric / 100), updated_at = v_now
   where provider_id = v_g.provider_id;
  update public.provider_wallets
     set balance = balance + (v_cents::numeric / 100), updated_at = v_now
   where provider_id = v_g.customer_id;

  insert into public.wallet_logs (provider_id, amount, type, order_id, description, idempotency_key) values
    (v_g.provider_id, -(v_cents::numeric / 100), 'goodwill_compensation', v_g.contract_id,
     '主动诚意补偿支出（batch21-goodwill:' || p_goodwill_id::text || '）：¥' || v_g.amount_yuan::text,
     'goodwill:' || p_goodwill_id::text || ':out'),
    (v_g.customer_id, (v_cents::numeric / 100), 'goodwill_compensation', v_g.contract_id,
     '服务方主动诚意补偿到账（batch21-goodwill:' || p_goodwill_id::text || '）：¥' || v_g.amount_yuan::text,
     'goodwill:' || p_goodwill_id::text || ':in');

  if p_mode = 'accept' then
    update public.provider_goodwill_compensations
       set status = 'accepted', responded_at = coalesce(responded_at, v_now), transferred_at = v_now
     where id = p_goodwill_id;
  else
    update public.provider_goodwill_compensations
       set transferred_at = v_now
     where id = p_goodwill_id;
  end if;

  return jsonb_build_object('transferred', true, 'reason', 'ok', 'status', 'accepted', 'amount_cents', v_cents);
end $$;

revoke all on function public.pause_contract_once(uuid, uuid, text, text) from public, anon, authenticated;
grant execute on function public.pause_contract_once(uuid, uuid, text, text) to service_role;
revoke all on function public.resume_contract_once(uuid, uuid, boolean) from public, anon, authenticated;
grant execute on function public.resume_contract_once(uuid, uuid, boolean) to service_role;
revoke all on function public.goodwill_transfer_once(uuid, bigint, text) from public, anon, authenticated;
grant execute on function public.goodwill_transfer_once(uuid, bigint, text) to service_role;
