-- Batch19A：延迟评价冷静期 + 服务者期望时薪/规范承诺 + AI 动作留痕 + 子女只读把关令牌
-- 1) contracts.review_unlock_at：三条结算路径写冷静期（线下+2h / 纯线上+30m）；存量已结算回填 settled_at（不误锁老数据）

alter table public.contracts
  add column if not exists review_unlock_at timestamptz;

update public.contracts
  set review_unlock_at = settled_at
  where fund_status = 'SETTLED' and review_unlock_at is null and settled_at is not null;

-- 2) profiles：期望基准时薪（冷启动价格锚供给侧）+ 规范服务承诺门（内部风控降权，确认后恢复）
alter table public.profiles
  add column if not exists expected_hourly_yuan numeric(10,2),
  add column if not exists service_promise_required boolean not null default false,
  add column if not exists service_promise_confirmed_at timestamptz;

alter table public.profiles
  drop constraint if exists profiles_expected_hourly_yuan_check;
alter table public.profiles
  add constraint profiles_expected_hourly_yuan_check
  check (expected_hourly_yuan is null or expected_hourly_yuan >= 0);

-- 3) wallet_logs.type 白名单增补 quality_bonus（全优平台返佣激励；其余沿现役全集只增不删）
alter table public.wallet_logs drop constraint if exists wallet_logs_type_check;
alter table public.wallet_logs add constraint wallet_logs_type_check
  check (type in (
    'payout', 'platform_fee', 'withdrawal', 'withdrawal_freeze',
    'split_instruction',
    'MILESTONE_PAYOUT', 'SLA_RELEASE', 'CHECKPOINT_RELEASE',
    'milestone_payout', 'sla_release', 'checkpoint_release',
    'satisfaction_base', 'satisfaction_hold_release',
    'withdrawal_payout', 'withdrawal_refund', 'withdrawal_fee',
    'dispute_settlement', 'REFERRAL_REWARD', 'quality_bonus'
  ));

-- 4) ai_action_logs：AI 动作留痕（仅管理员可读；写入走 service 角色 best-effort）
create table if not exists public.ai_action_logs (
  id uuid primary key default gen_random_uuid(),
  action_type text not null,
  actor_user_id uuid,
  contract_id uuid,
  demand_id uuid,
  status text,
  duration_ms integer,
  adopted boolean,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_ai_action_logs_action_created
  on public.ai_action_logs (action_type, created_at desc);
create index if not exists idx_ai_action_logs_created
  on public.ai_action_logs (created_at desc);

alter table public.ai_action_logs enable row level security;

drop policy if exists ai_action_logs_admin_select on public.ai_action_logs;
create policy ai_action_logs_admin_select on public.ai_action_logs
  for select using (
    exists (select 1 from public.profiles where id = auth.uid() and role = 'admin')
  );

drop policy if exists ai_action_logs_admin_insert on public.ai_action_logs;
create policy ai_action_logs_admin_insert on public.ai_action_logs
  for insert with check (
    exists (select 1 from public.profiles where id = auth.uid() and role = 'admin')
  );

-- 5) family_review_tokens：子女/家人免登录只读核对令牌（服务端脱敏渲染；结案作废）
create table if not exists public.family_review_tokens (
  id uuid primary key default gen_random_uuid(),
  token text not null unique,
  contract_id uuid not null references public.contracts(id) on delete cascade,
  created_by uuid not null,
  confirmed_at timestamptz,
  expires_at timestamptz not null,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists idx_family_review_tokens_contract
  on public.family_review_tokens (contract_id, created_at desc);

alter table public.family_review_tokens enable row level security;

drop policy if exists family_review_tokens_creator_select on public.family_review_tokens;
create policy family_review_tokens_creator_select on public.family_review_tokens
  for select using (
    created_by = auth.uid()
    or exists (select 1 from public.profiles where id = auth.uid() and role = 'admin')
  );

drop policy if exists family_review_tokens_creator_insert on public.family_review_tokens;
create policy family_review_tokens_creator_insert on public.family_review_tokens
  for insert with check (created_by = auth.uid());

drop policy if exists family_review_tokens_creator_update on public.family_review_tokens;
create policy family_review_tokens_creator_update on public.family_review_tokens
  for update using (
    created_by = auth.uid()
    or exists (select 1 from public.profiles where id = auth.uid() and role = 'admin')
  );

-- realtime 订阅（通知/状态类增量表惯例；ai_action_logs 为审计表不入 realtime）
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'family_review_tokens'
  ) then
    alter publication supabase_realtime add table public.family_review_tokens;
  end if;
exception when others then
  raise notice 'family_review_tokens realtime add skipped: %', sqlerrm;
end $$;
