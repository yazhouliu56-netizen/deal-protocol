-- 20261231: 隐私 RLS 收紧（全站重整第 1 批 P0 止血）
-- 背景：demands OPEN 行曾对 PUBLIC 可读（含精确经纬度列）；protocols matching 态
-- 对任意角色可读整行（category_fields 内含 bizParams.exactAddress 与坐标）；
-- demands 整表在 supabase_realtime 发布中，订阅者可在传输层收到整行 WAL 载荷。
-- 服务端一律走 service_role（或受控读口）不受影响；前端直查仅取白名单非坐标列。
--
-- 1) 管理员判定统一为大小写不敏感 role/roles（与 src/lib/role.ts isAdminProfile 同口径）
-- 2) demands SELECT：仅 authenticated；OPEN 大厅可见 + 当事方别名 + matched/+provider
--    + 家庭成员（account_group_id）+ 管理员。匿名（anon）无读口。
-- 3) protocols SELECT：仅 demander/provider/管理员（删除 status='matching' 全员可读）。
-- 4) demands 精确坐标列对 anon/authenticated 收回列级 SELECT（service_role 不受影响；
--    当事方精确地址走服务端 fulfill-address 受控读口）。
-- 5) demands 摘出 supabase_realtime 发布：大厅/买家列表/管理看板改轮询保鲜，
--    杜绝整行载荷经 WebSocket 下发坐标。

create or replace function public.is_admin_profile(uid uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.profiles p
    where p.id = uid
      and (lower(p.role) = 'admin'
        or lower(coalesce(p.roles, '')) ~ '(^|[^a-z])admin([^a-z]|$)')
  )
$$;

revoke all on function public.is_admin_profile(uuid) from public;
grant execute on function public.is_admin_profile(uuid) to anon, authenticated;

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$ select public.is_admin_profile(auth.uid()) $$;

revoke all on function public.is_admin() from public;
grant execute on function public.is_admin() to anon, authenticated;

-- 家庭成员判定（幂等重申，语义同 20261227_batch20_household_partner）
create or replace function public.is_group_member(p_group_id uuid, p_user_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.group_members where group_id = p_group_id and user_id = p_user_id)
      or exists (select 1 from public.account_groups where id = p_group_id and owner_user_id = p_user_id);
$$;
revoke execute on function public.is_group_member(uuid, uuid) from public;
grant execute on function public.is_group_member(uuid, uuid) to authenticated, service_role;

alter table public.demands enable row level security;
alter table public.protocols enable row level security;

do $$
declare r record;
begin
  for r in
    select policyname from pg_policies
    where schemaname = 'public' and tablename = 'demands' and cmd = 'SELECT'
  loop
    execute format('drop policy if exists %I on public.demands', r.policyname);
  end loop;
  for r in
    select policyname from pg_policies
    where schemaname = 'public' and tablename = 'protocols' and cmd = 'SELECT'
  loop
    execute format('drop policy if exists %I on public.protocols', r.policyname);
  end loop;
end $$;

create policy "demands_select_safe" on public.demands
  for select to authenticated
  using (
    status = 'OPEN'
    or auth.uid() = demander_id
    or auth.uid() = client_id
    or auth.uid() = customer_id
    or auth.uid() = matched_provider_id
    or auth.uid() = provider_id
    or (account_group_id is not null and public.is_group_member(account_group_id, auth.uid()))
    or public.is_admin_profile(auth.uid())
  );

create policy "protocols_select_safe" on public.protocols
  for select to authenticated
  using (
    demander_id = auth.uid()
    or provider_id = auth.uid()
    or public.is_admin_profile(auth.uid())
  );

-- 表级 SELECT 授权无法单列回收：先撤销表级 SELECT，再按列授予非坐标列（authenticated）。
revoke select on public.demands from anon, authenticated;
grant select (
  id, protocol_id, demander_id, client_id, customer_id, matched_provider_id, provider_id,
  title, description, budget, price, status, released_at, platform_fee, provider_net,
  certificate_images, version, embedding, created_at, updated_at, vision_quality_score,
  publish_fee_due, custom_platform_due, fee_status, estimated_arrival_min, city_tier,
  assigned_at, comp_due, arrival_confirmed_at, timeslot_start, timeslot_end,
  arrival_distance_m, arrival_code, pre_authorized_channel, pre_authorized_at,
  pre_authorized_amount, target_provider_id, rebook_from_contract_id, topology_mode,
  demander_slots, provider_slots, is_zero_commission_buddy, account_group_id,
  is_direct_contract, demand_partner_org_id, supply_partner_org_id
) on public.demands to authenticated;

do $$
begin
  if exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'demands'
  ) then
    alter publication supabase_realtime drop table public.demands;
  end if;
end $$;
