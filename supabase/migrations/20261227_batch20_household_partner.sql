-- 批20 切片B：家庭空间 + 热插拔合作组织 + 三本账 + 会员券面扩容（增量，只增不改既有语义）。
-- 幂等可重复执行；本地用 --local 增量执行，云端须在 SQL Editor 按文件名顺序手工执行（严禁无参 db push / db reset）。
-- 依据 docs/FINAL_CONSENSUS.md §2/§3/§4/§5 与 DESIGN_CONSTITUTION §9；宪法收敛：条文 #2 #6 #8。

-- ── 1. 家庭空间：account_groups / group_members / household_fixed_providers ──
create table if not exists public.account_groups (
  id uuid primary key default gen_random_uuid(),
  group_type text not null default 'household' check (group_type in ('household')),
  name text not null default '',
  owner_user_id uuid not null,
  invite_code text not null,
  shared_assets jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists uq_account_groups_invite_code on public.account_groups (invite_code);

create table if not exists public.group_members (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.account_groups(id) on delete cascade,
  user_id uuid not null,
  member_role text not null default 'co_manager' check (member_role in ('payer_admin', 'elder_member', 'co_manager')),
  joined_at timestamptz not null default now()
);
create unique index if not exists uq_group_members_group_user on public.group_members (group_id, user_id);
create index if not exists idx_group_members_user on public.group_members (user_id);

create table if not exists public.household_fixed_providers (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.account_groups(id) on delete cascade,
  provider_id uuid not null,
  added_by uuid,
  note text not null default '',
  priority_rank int not null default 0 check (priority_rank >= 0),
  is_priority boolean not null default false,
  created_at timestamptz not null default now()
);
create unique index if not exists uq_household_fixed_group_provider on public.household_fixed_providers (group_id, provider_id);
create index if not exists idx_household_fixed_group on public.household_fixed_providers (group_id, priority_rank desc);

-- 成员判定 SECURITY DEFINER 助手（防 RLS 互递归；仅返布尔）。
create or replace function public.is_group_member(p_group_id uuid, p_user_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.group_members where group_id = p_group_id and user_id = p_user_id)
      or exists (select 1 from public.account_groups where id = p_group_id and owner_user_id = p_user_id);
$$;
revoke execute on function public.is_group_member(uuid, uuid) from public;
grant execute on function public.is_group_member(uuid, uuid) to authenticated, service_role;

-- 每家庭最多 5 人：插入前 advisory 锁 + 计数硬闸（并发双插亦不超限）。
create or replace function public.guard_household_member_limit()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform pg_advisory_xact_lock(hashtext('household:' || new.group_id::text));
  if (select count(*) from public.group_members where group_id = new.group_id) >= 5 then
    raise exception 'HOUSEHOLD_MEMBER_LIMIT' using errcode = '23514';
  end if;
  return new;
end;
$$;
drop trigger if exists trg_guard_household_member_limit on public.group_members;
create trigger trg_guard_household_member_limit
  before insert on public.group_members
  for each row execute function public.guard_household_member_limit();

alter table public.account_groups enable row level security;
alter table public.group_members enable row level security;
alter table public.household_fixed_providers enable row level security;

drop policy if exists account_groups_select_member on public.account_groups;
create policy account_groups_select_member on public.account_groups for select
  using (owner_user_id = auth.uid() or public.is_group_member(id, auth.uid())
    or exists (select 1 from public.profiles where id = auth.uid() and role = 'admin'));
drop policy if exists account_groups_insert_owner on public.account_groups;
create policy account_groups_insert_owner on public.account_groups for insert
  with check (owner_user_id = auth.uid());
drop policy if exists account_groups_update_owner on public.account_groups;
create policy account_groups_update_owner on public.account_groups for update
  using (owner_user_id = auth.uid() or exists (select 1 from public.profiles where id = auth.uid() and role = 'admin'))
  with check (owner_user_id = auth.uid() or exists (select 1 from public.profiles where id = auth.uid() and role = 'admin'));

drop policy if exists group_members_select_member on public.group_members;
create policy group_members_select_member on public.group_members for select
  using (user_id = auth.uid() or public.is_group_member(group_id, auth.uid())
    or exists (select 1 from public.profiles where id = auth.uid() and role = 'admin'));
drop policy if exists group_members_insert_self on public.group_members;
create policy group_members_insert_self on public.group_members for insert
  with check (user_id = auth.uid() or public.is_group_member(group_id, auth.uid()));
drop policy if exists group_members_update_self on public.group_members;
create policy group_members_update_self on public.group_members for update
  using (user_id = auth.uid() or public.is_group_member(group_id, auth.uid()));
drop policy if exists group_members_delete_self on public.group_members;
create policy group_members_delete_self on public.group_members for delete
  using (user_id = auth.uid() or public.is_group_member(group_id, auth.uid())
    or exists (select 1 from public.profiles where id = auth.uid() and role = 'admin'));

drop policy if exists household_fixed_select_member on public.household_fixed_providers;
create policy household_fixed_select_member on public.household_fixed_providers for select
  using (public.is_group_member(group_id, auth.uid())
    or exists (select 1 from public.profiles where id = auth.uid() and role = 'admin'));
drop policy if exists household_fixed_write_member on public.household_fixed_providers;
create policy household_fixed_write_member on public.household_fixed_providers for insert
  with check (public.is_group_member(group_id, auth.uid()));
drop policy if exists household_fixed_update_member on public.household_fixed_providers;
create policy household_fixed_update_member on public.household_fixed_providers for update
  using (public.is_group_member(group_id, auth.uid()));
drop policy if exists household_fixed_delete_member on public.household_fixed_providers;
create policy household_fixed_delete_member on public.household_fixed_providers for delete
  using (public.is_group_member(group_id, auth.uid()));

-- ── 2. 热插拔合作组织：partner_organizations / partner_members ──
create table if not exists public.partner_organizations (
  id uuid primary key default gen_random_uuid(),
  name text not null default '',
  org_type text not null check (org_type in ('community_hub', 'service_team', 'online_creator', 'licensed_partner')),
  owner_user_id uuid not null,
  capabilities text[] not null default '{}',
  split_rule jsonb not null default '{}'::jsonb,
  promo_code text not null,
  status text not null default 'active' check (status in ('active', 'suspended', 'closed')),
  cultivation_days int not null default 90 check (cultivation_days >= 0),
  cultivation_max_orders int not null default 10 check (cultivation_max_orders >= 0),
  promo_fee_pct numeric(5,2) not null default 20 check (promo_fee_pct >= 0 and promo_fee_pct <= 100),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists uq_partner_orgs_promo_code on public.partner_organizations (promo_code);
create index if not exists idx_partner_orgs_owner on public.partner_organizations (owner_user_id);

create table if not exists public.partner_members (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.partner_organizations(id) on delete cascade,
  user_id uuid not null,
  role text not null default 'member' check (role in ('leader', 'member')),
  agreed_split_pct numeric(5,2) check (agreed_split_pct is null or (agreed_split_pct >= 0 and agreed_split_pct <= 15)),
  agreed_at timestamptz,
  left_at timestamptz,
  created_at timestamptz not null default now()
);
create unique index if not exists uq_partner_members_active on public.partner_members (org_id, user_id) where left_at is null;
create index if not exists idx_partner_members_user on public.partner_members (user_id, left_at);

create or replace function public.is_partner_member(p_org_id uuid, p_user_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.partner_members where org_id = p_org_id and user_id = p_user_id and left_at is null)
      or exists (select 1 from public.partner_organizations where id = p_org_id and owner_user_id = p_user_id);
$$;
revoke execute on function public.is_partner_member(uuid, uuid) from public;
grant execute on function public.is_partner_member(uuid, uuid) to authenticated, service_role;

alter table public.partner_organizations enable row level security;
alter table public.partner_members enable row level security;

drop policy if exists partner_orgs_select_member on public.partner_organizations;
create policy partner_orgs_select_member on public.partner_organizations for select
  using (owner_user_id = auth.uid() or public.is_partner_member(id, auth.uid())
    or exists (select 1 from public.profiles where id = auth.uid() and role = 'admin'));
drop policy if exists partner_orgs_insert_owner on public.partner_organizations;
create policy partner_orgs_insert_owner on public.partner_organizations for insert
  with check (owner_user_id = auth.uid());
drop policy if exists partner_orgs_update_owner on public.partner_organizations;
create policy partner_orgs_update_owner on public.partner_organizations for update
  using (owner_user_id = auth.uid() or exists (select 1 from public.profiles where id = auth.uid() and role = 'admin'))
  with check (owner_user_id = auth.uid() or exists (select 1 from public.profiles where id = auth.uid() and role = 'admin'));

drop policy if exists partner_members_select_member on public.partner_members;
create policy partner_members_select_member on public.partner_members for select
  using (user_id = auth.uid() or public.is_partner_member(org_id, auth.uid())
    or exists (select 1 from public.profiles where id = auth.uid() and role = 'admin'));
drop policy if exists partner_members_insert_self on public.partner_members;
create policy partner_members_insert_self on public.partner_members for insert
  with check (user_id = auth.uid() or public.is_partner_member(org_id, auth.uid()));
drop policy if exists partner_members_update_self on public.partner_members;
create policy partner_members_update_self on public.partner_members for update
  using (user_id = auth.uid() or public.is_partner_member(org_id, auth.uid()));

-- ── 3. 内部三本账记账（供第 21 批双边引擎消费；直签只落 base_platform 行）──
create table if not exists public.commission_ledger_entries (
  id uuid primary key default gen_random_uuid(),
  contract_id uuid,
  demand_id uuid,
  source_type text not null check (source_type in ('milestone', 'satisfaction', 'dispute')),
  source_id uuid,
  ledger_kind text not null check (ledger_kind in ('base_platform', 'supply_perf', 'demand_feedback')),
  amount_yuan numeric(12,2) not null check (amount_yuan >= 0),
  provider_id uuid,
  customer_id uuid,
  partner_org_id uuid,
  created_at timestamptz not null default now()
);
create index if not exists idx_commission_ledger_contract on public.commission_ledger_entries (contract_id, source_type, source_id);
create index if not exists idx_commission_ledger_created on public.commission_ledger_entries (created_at desc);

alter table public.commission_ledger_entries enable row level security;
drop policy if exists commission_ledger_select_admin on public.commission_ledger_entries;
create policy commission_ledger_select_admin on public.commission_ledger_entries for select
  using (exists (select 1 from public.profiles where id = auth.uid() and role = 'admin'));

-- ── 4. demands / contracts 归因与直签列（可空增量，老行默认中性零漂移）──
alter table public.demands add column if not exists account_group_id uuid references public.account_groups(id) on delete set null;
alter table public.demands add column if not exists is_direct_contract boolean not null default false;
alter table public.demands add column if not exists demand_partner_org_id uuid references public.partner_organizations(id) on delete set null;
alter table public.demands add column if not exists supply_partner_org_id uuid references public.partner_organizations(id) on delete set null;

alter table public.contracts add column if not exists account_group_id uuid references public.account_groups(id) on delete set null;
alter table public.contracts add column if not exists is_direct_contract boolean not null default false;
alter table public.contracts add column if not exists demand_partner_org_id uuid references public.partner_organizations(id) on delete set null;
alter table public.contracts add column if not exists supply_partner_org_id uuid references public.partner_organizations(id) on delete set null;
alter table public.contracts add column if not exists household_warranty_bonus_days int not null default 0 check (household_warranty_bonus_days >= 0);

alter table public.user_memberships add column if not exists account_group_id uuid references public.account_groups(id) on delete set null;

-- ── 5. user_vouchers 扩面：比例券 discount_pct + 新类型（服务费免券 / 改期豁免卡）；固定金额券口径不变 ──
alter table public.user_vouchers add column if not exists discount_pct numeric(5,2) check (discount_pct is null or (discount_pct > 0 and discount_pct <= 100));
alter table public.user_vouchers alter column amount_yuan drop not null;
alter table public.user_vouchers drop constraint if exists user_vouchers_voucher_type_check;
alter table public.user_vouchers add constraint user_vouchers_voucher_type_check
  check (voucher_type in ('referral_unlock', 'repurchase_14d', 'service_recovery', 'service_fee_waiver', 'reschedule_waiver'));
alter table public.user_vouchers drop constraint if exists user_vouchers_amount_yuan_check;
alter table public.user_vouchers add constraint user_vouchers_amount_yuan_check
  check (amount_yuan is null or amount_yuan > 0);

-- ── 6. wallet_logs 类型白名单增补 partner_split（只增不删）──
alter table public.wallet_logs drop constraint if exists wallet_logs_type_check;
alter table public.wallet_logs add constraint wallet_logs_type_check check (type in (
  'payout','platform_fee','withdrawal','withdrawal_freeze','split_instruction',
  'MILESTONE_PAYOUT','SLA_RELEASE','CHECKPOINT_RELEASE',
  'milestone_payout','sla_release','checkpoint_release',
  'satisfaction_base','satisfaction_hold_release',
  'withdrawal_payout','withdrawal_refund','withdrawal_fee',
  'dispute_settlement','REFERRAL_REWARD','quality_bonus','inspection_fee',
  'buddy_deposit_refund','voucher_subsidy','buddy_deposit_forfeit',
  'partner_split'
));

-- ── 7. 家庭两表纳入 realtime（守卫式，失败只 NOTICE；账本类不入）──
do $$
begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'account_groups') then
    alter publication supabase_realtime add table public.account_groups;
  end if;
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'group_members') then
    alter publication supabase_realtime add table public.group_members;
  end if;
exception when others then
  raise notice 'batch20 realtime add skipped: %', sqlerrm;
end $$;

-- ── 8. platform_config 写入切片A四维低佣默认（仅替换 commissionPolicy 键，其余 fees 不动；与 base DEFAULT_COMMISSION_POLICY 同步）──
update public.platform_config
set config = jsonb_set(
  config, '{fees,commissionPolicy}',
  '{"onlineRate":0.08,"functionalRate":0.09,"experientialRate":0.1,"hybridRate":0.09,"midTierRate":0.065,"midTierRateR3":0.07,"largeTierRate":0.035,"largeTierRateR3":0.04,"tier1ThresholdYuan":500,"tier2ThresholdYuan":2000,"capYuanPerOrder":450,"largeProjectThresholdYuan":20000,"largeProjectCapYuan":3000,"repeatMidCapRate":0.075,"repeatFloorRate":0.05,"repeatFloorRateR3":0.07,"directRate":0.04,"directCapYuan":200,"ledgerBaseShare":0.5,"ledgerSupplyShare":0.25,"ledgerDemandShare":0.25,"highRiskUplift":0,"highTicketThresholdYuan":500,"highTicketExcessRateFactor":1}'::jsonb,
  true)
where id = 'singleton';
