-- Batch19C：多席位契约拓扑 + 会员/抵扣券账本
-- 1) 多席位拓扑列（默认 1:1 全兼容，存量零漂移）
alter table public.demands
  add column if not exists topology_mode text not null default 'one_to_one'
    check (topology_mode in ('one_to_one', 'one_to_many', 'many_to_one', 'many_to_many', 'buddy_meetup')),
  add column if not exists demander_slots integer not null default 1 check (demander_slots >= 1),
  add column if not exists provider_slots integer not null default 1 check (provider_slots >= 1),
  add column if not exists is_zero_commission_buddy boolean not null default false;

alter table public.contracts
  add column if not exists topology_mode text not null default 'one_to_one'
    check (topology_mode in ('one_to_one', 'one_to_many', 'many_to_one', 'many_to_many', 'buddy_meetup')),
  add column if not exists demander_slots integer not null default 1 check (demander_slots >= 1),
  add column if not exists provider_slots integer not null default 1 check (provider_slots >= 1),
  add column if not exists is_zero_commission_buddy boolean not null default false;

alter table public.contracts
  add column if not exists platform_subsidy_yuan numeric(12,2) not null default 0 check (platform_subsidy_yuan >= 0);

-- 2) 席位参与表（各付各的、逐席位释放；RLS 本人/同单参与方/管理员可读）
create table if not exists public.contract_participants (
  id uuid primary key default gen_random_uuid(),
  demand_id uuid not null references public.demands(id) on delete cascade,
  contract_id uuid references public.contracts(id) on delete cascade,
  user_id uuid not null,
  role text not null check (role in ('demander', 'provider')),
  seat_index integer not null default 0 check (seat_index >= 0),
  share_amount_yuan numeric(12,2) not null default 0 check (share_amount_yuan >= 0),
  deposit_amount_yuan numeric(12,2) not null default 0 check (deposit_amount_yuan >= 0),
  escrow_status text not null default 'unpaid'
    check (escrow_status in ('unpaid', 'held', 'released', 'refunded', 'forfeited')),
  arrival_verified_at timestamptz,
  completion_status text not null default 'pending'
    check (completion_status in ('pending', 'submitted', 'confirmed', 'cancelled')),
  payout_amount_yuan numeric(12,2) not null default 0 check (payout_amount_yuan >= 0),
  created_at timestamptz not null default now()
);

create unique index if not exists uq_contract_participants_seat
  on public.contract_participants (demand_id, role, seat_index);
create index if not exists idx_contract_participants_user
  on public.contract_participants (user_id, created_at desc);
create index if not exists idx_contract_participants_contract
  on public.contract_participants (contract_id);

alter table public.contract_participants enable row level security;

drop policy if exists contract_participants_party_read on public.contract_participants;
create policy contract_participants_party_read on public.contract_participants
  for select using (
    user_id = auth.uid()
    or exists (
      select 1 from public.contract_participants peer
      where peer.demand_id = contract_participants.demand_id and peer.user_id = auth.uid()
    )
    or exists (select 1 from public.profiles where id = auth.uid() and role = 'admin')
  );

drop policy if exists contract_participants_self_write on public.contract_participants;
create policy contract_participants_self_write on public.contract_participants
  for insert with check (user_id = auth.uid());

drop policy if exists contract_participants_party_update on public.contract_participants;
create policy contract_participants_party_update on public.contract_participants
  for update using (
    user_id = auth.uid()
    or exists (select 1 from public.profiles where id = auth.uid() and role = 'admin')
  );

-- 3) 会员表（双身份通用；月度计数器随月重置由服务层判定）
create table if not exists public.user_memberships (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  plan_code text not null default 'super',
  status text not null default 'active' check (status in ('active', 'expired', 'cancelled')),
  started_at timestamptz not null default now(),
  expires_at timestamptz not null,
  monthly_commission_saved_yuan numeric(12,2) not null default 0 check (monthly_commission_saved_yuan >= 0),
  monthly_free_posts_used integer not null default 0 check (monthly_free_posts_used >= 0),
  monthly_buddy_free_used integer not null default 0 check (monthly_buddy_free_used >= 0),
  created_at timestamptz not null default now()
);

create unique index if not exists uq_user_memberships_user
  on public.user_memberships (user_id);

alter table public.user_memberships enable row level security;

drop policy if exists user_memberships_self_read on public.user_memberships;
create policy user_memberships_self_read on public.user_memberships
  for select using (
    user_id = auth.uid()
    or exists (select 1 from public.profiles where id = auth.uid() and role = 'admin')
  );

drop policy if exists user_memberships_self_write on public.user_memberships;
create policy user_memberships_self_write on public.user_memberships
  for insert with check (user_id = auth.uid());

drop policy if exists user_memberships_self_update on public.user_memberships;
create policy user_memberships_self_update on public.user_memberships
  for update using (
    user_id = auth.uid()
    or exists (select 1 from public.profiles where id = auth.uid() and role = 'admin')
  );

-- 4) 抵扣券表（平台贴补；同来源防重发唯一键）
create table if not exists public.user_vouchers (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  voucher_type text not null check (voucher_type in ('referral_unlock', 'repurchase_14d', 'service_recovery')),
  amount_yuan numeric(12,2) not null check (amount_yuan > 0),
  min_order_yuan numeric(12,2) not null default 0 check (min_order_yuan >= 0),
  status text not null default 'available' check (status in ('available', 'used', 'expired')),
  source_ref text not null default '',
  used_contract_id uuid,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

create unique index if not exists uq_user_vouchers_source
  on public.user_vouchers (user_id, voucher_type, source_ref) where source_ref <> '';
create index if not exists idx_user_vouchers_user_status
  on public.user_vouchers (user_id, status, expires_at);

alter table public.user_vouchers enable row level security;

drop policy if exists user_vouchers_self_read on public.user_vouchers;
create policy user_vouchers_self_read on public.user_vouchers
  for select using (
    user_id = auth.uid()
    or exists (select 1 from public.profiles where id = auth.uid() and role = 'admin')
  );

drop policy if exists user_vouchers_self_write on public.user_vouchers;
create policy user_vouchers_self_write on public.user_vouchers
  for insert with check (user_id = auth.uid());

drop policy if exists user_vouchers_self_update on public.user_vouchers;
create policy user_vouchers_self_update on public.user_vouchers
  for update using (
    user_id = auth.uid()
    or exists (select 1 from public.profiles where id = auth.uid() and role = 'admin')
  );

-- wallet_logs.type 白名单增补（搭子守约金退/没收 + 券平台贴补；沿 19B 全集只增不删）
alter table public.wallet_logs drop constraint if exists wallet_logs_type_check;
alter table public.wallet_logs add constraint wallet_logs_type_check
  check (type in (
    'payout', 'platform_fee', 'withdrawal', 'withdrawal_freeze',
    'split_instruction',
    'MILESTONE_PAYOUT', 'SLA_RELEASE', 'CHECKPOINT_RELEASE',
    'milestone_payout', 'sla_release', 'checkpoint_release',
    'satisfaction_base', 'satisfaction_hold_release',
    'withdrawal_payout', 'withdrawal_refund', 'withdrawal_fee',
    'dispute_settlement', 'REFERRAL_REWARD', 'quality_bonus', 'inspection_fee',
    'buddy_deposit_refund', 'voucher_subsidy', 'buddy_deposit_forfeit'
  ));

-- realtime：席位表入订阅（多席位状态实时口径；会员/券为账本表不入）
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'contract_participants'
  ) then
    alter publication supabase_realtime add table public.contract_participants;
  end if;
exception when others then
  raise notice 'contract_participants realtime add skipped: %', sqlerrm;
end $$;
