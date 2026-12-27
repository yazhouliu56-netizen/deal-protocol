-- 第21批：双边活水回馈引擎（供给绩效周结 + 需求72h助力）+ 纯线上保护数据面 + 经典微机制留痕表
-- 只增不改既有语义（宪法 #2）；全部新表启用 RLS（wild-tables 门禁）。

-- ── 1. 完美单标记（无责申诉保护单 appeal_protected=true 仍可入池；闭环互刷以 excluded_reason 留痕剔除）──
create table if not exists public.perfect_orders (
  id uuid primary key default gen_random_uuid(),
  contract_id uuid not null unique references public.contracts(id) on delete cascade,
  provider_id uuid not null,
  customer_id uuid not null,
  gmv_yuan numeric(12,2) not null check (gmv_yuan >= 0),
  week_of date not null,
  source text not null default 'settlement' check (source in ('settlement', 'appeal_protected', 'weekly_scan')),
  appeal_protected boolean not null default false,
  excluded_reason text,
  created_at timestamptz not null default now()
);
create index if not exists idx_perfect_orders_provider_week on public.perfect_orders (provider_id, week_of);
create index if not exists idx_perfect_orders_week on public.perfect_orders (week_of);

-- ── 2. 供给侧绩效周结发放（每人每周一行，幂等）──
create table if not exists public.perf_payouts (
  id uuid primary key default gen_random_uuid(),
  provider_id uuid not null,
  week_of date not null,
  amount_yuan numeric(12,2) not null check (amount_yuan >= 0),
  order_count int not null default 0,
  total_gmv_yuan numeric(12,2) not null default 0,
  status text not null default 'paid' check (status in ('paid')),
  created_at timestamptz not null default now(),
  unique (provider_id, week_of)
);

-- ── 3. 需求侧 72 小时助力会话 + 逐次预锁助力 + 周结发放 ──
create table if not exists public.demand_boost_sessions (
  id uuid primary key default gen_random_uuid(),
  contract_id uuid not null unique references public.contracts(id) on delete cascade,
  beneficiary_id uuid not null,
  token text not null unique,
  target_yuan numeric(12,2) not null check (target_yuan > 0),
  remaining_yuan numeric(12,2) not null check (remaining_yuan >= 0),
  consumed_yuan numeric(12,2) not null default 0 check (consumed_yuan >= 0),
  status text not null default 'active' check (status in ('active', 'settled', 'expired')),
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index if not exists idx_boost_sessions_beneficiary on public.demand_boost_sessions (beneficiary_id, status);

create table if not exists public.demand_boost_assists (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.demand_boost_sessions(id) on delete cascade,
  helper_id uuid not null,
  helper_is_new_realname boolean not null default false,
  same_household boolean not null default false,
  amount_yuan numeric(12,2) not null check (amount_yuan > 0),
  crit_kind text not null default 'none' check (crit_kind in ('none', 'double', 'free')),
  week_of date not null,
  created_at timestamptz not null default now()
);
create index if not exists idx_boost_assists_helper_week on public.demand_boost_assists (helper_id, week_of);
create index if not exists idx_boost_assists_session on public.demand_boost_assists (session_id, created_at);

create table if not exists public.demand_feedback_payouts (
  id uuid primary key default gen_random_uuid(),
  beneficiary_id uuid not null,
  session_id uuid not null unique references public.demand_boost_sessions(id) on delete cascade,
  amount_yuan numeric(12,2) not null check (amount_yuan >= 0),
  week_of date not null,
  status text not null default 'paid' check (status in ('paid')),
  created_at timestamptz not null default now()
);

-- ── 4. 丰田式温和安灯暂停留痕 + contracts 暂停起计时 ──
create table if not exists public.contract_pause_events (
  id uuid primary key default gen_random_uuid(),
  contract_id uuid not null references public.contracts(id) on delete cascade,
  initiated_by uuid not null,
  reason text not null default '',
  photo_url text,
  status text not null default 'paused' check (status in ('paused', 'resumed')),
  paused_at timestamptz not null default now(),
  resumed_at timestamptz,
  pause_minutes int not null default 0 check (pause_minutes >= 0),
  created_at timestamptz not null default now()
);
create index if not exists idx_pause_events_contract on public.contract_pause_events (contract_id, status);

alter table public.contracts add column if not exists paused_at timestamptz;

-- ── 5. 服务方主动小额自赔（¥10~¥50，接受即转账或结算扣退，免违约扣分）──
create table if not exists public.provider_goodwill_compensations (
  id uuid primary key default gen_random_uuid(),
  contract_id uuid not null references public.contracts(id) on delete cascade,
  provider_id uuid not null,
  customer_id uuid not null,
  amount_yuan numeric(12,2) not null check (amount_yuan >= 10 and amount_yuan <= 50),
  apology text not null default '',
  status text not null default 'pending' check (status in ('pending', 'accepted', 'rejected')),
  transferred_at timestamptz,
  created_at timestamptz not null default now(),
  responded_at timestamptz
);
create index if not exists idx_goodwill_contract on public.provider_goodwill_compensations (contract_id, status);

-- ── 6. MIT 私密再约问卷（仅平台风控/管理员可见，绝不进入公开名片与任何公开接口）──
create table if not exists public.private_reuse_surveys (
  id uuid primary key default gen_random_uuid(),
  contract_id uuid not null unique references public.contracts(id) on delete cascade,
  reviewer_id uuid not null,
  provider_id uuid not null,
  would_reuse boolean not null,
  created_at timestamptz not null default now()
);

-- ── 7. RLS：管理员全读；本人/当事方最小读面（写一律走服务端 service）──
alter table public.perfect_orders enable row level security;
alter table public.perf_payouts enable row level security;
alter table public.demand_boost_sessions enable row level security;
alter table public.demand_boost_assists enable row level security;
alter table public.demand_feedback_payouts enable row level security;
alter table public.contract_pause_events enable row level security;
alter table public.provider_goodwill_compensations enable row level security;
alter table public.private_reuse_surveys enable row level security;

drop policy if exists perfect_orders_select_own on public.perfect_orders;
create policy perfect_orders_select_own on public.perfect_orders for select
  using (provider_id = auth.uid() or customer_id = auth.uid()
    or exists (select 1 from public.profiles where id = auth.uid() and role = 'admin'));

drop policy if exists perf_payouts_select_own on public.perf_payouts;
create policy perf_payouts_select_own on public.perf_payouts for select
  using (provider_id = auth.uid()
    or exists (select 1 from public.profiles where id = auth.uid() and role = 'admin'));

drop policy if exists boost_sessions_select_beneficiary on public.demand_boost_sessions;
create policy boost_sessions_select_beneficiary on public.demand_boost_sessions for select
  using (beneficiary_id = auth.uid()
    or exists (select 1 from public.profiles where id = auth.uid() and role = 'admin'));

drop policy if exists boost_assists_select_party on public.demand_boost_assists;
create policy boost_assists_select_party on public.demand_boost_assists for select
  using (helper_id = auth.uid()
    or exists (select 1 from public.demand_boost_sessions s where s.id = demand_boost_assists.session_id and s.beneficiary_id = auth.uid())
    or exists (select 1 from public.profiles where id = auth.uid() and role = 'admin'));

drop policy if exists demand_feedback_payouts_select_own on public.demand_feedback_payouts;
create policy demand_feedback_payouts_select_own on public.demand_feedback_payouts for select
  using (beneficiary_id = auth.uid()
    or exists (select 1 from public.profiles where id = auth.uid() and role = 'admin'));

drop policy if exists pause_events_select_party on public.contract_pause_events;
create policy pause_events_select_party on public.contract_pause_events for select
  using (exists (select 1 from public.contracts c where c.id = contract_pause_events.contract_id
      and (c.customer_id = auth.uid() or c.provider_id = auth.uid()))
    or exists (select 1 from public.profiles where id = auth.uid() and role = 'admin'));

drop policy if exists goodwill_select_party on public.provider_goodwill_compensations;
create policy goodwill_select_party on public.provider_goodwill_compensations for select
  using (provider_id = auth.uid() or customer_id = auth.uid()
    or exists (select 1 from public.profiles where id = auth.uid() and role = 'admin'));

drop policy if exists reuse_surveys_select_admin on public.private_reuse_surveys;
create policy reuse_surveys_select_admin on public.private_reuse_surveys for select
  using (exists (select 1 from public.profiles where id = auth.uid() and role = 'admin'));

-- ── 8. wallet_logs 类型白名单增补（只增不删）：绩效激励 / 需求回馈 / 主动自赔 ──
alter table public.wallet_logs drop constraint if exists wallet_logs_type_check;
alter table public.wallet_logs add constraint wallet_logs_type_check check (type in (
  'payout','platform_fee','withdrawal','withdrawal_freeze','split_instruction',
  'MILESTONE_PAYOUT','SLA_RELEASE','CHECKPOINT_RELEASE',
  'milestone_payout','sla_release','checkpoint_release',
  'satisfaction_base','satisfaction_hold_release',
  'withdrawal_payout','withdrawal_refund','withdrawal_fee',
  'dispute_settlement','REFERRAL_REWARD','quality_bonus','inspection_fee',
  'buddy_deposit_refund','voucher_subsidy','buddy_deposit_forfeit',
  'partner_split','perf_incentive','demand_feedback','goodwill_compensation'
));
