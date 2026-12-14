-- 20261214 Batch12：高留存四玩法——A1 预授权直签 / 收藏复约定向 / 周期契约 / 行前改期
-- 1) demands 预授权标记列 + 定向邀约/复约来源列（单列增量，表 RLS 已启用）；
-- 2) favorite_providers 新表（RLS 仅本人读写）；
-- 3) recurring_plans 新表（RLS 当事双方+管理员可读，写入走服务端）；
-- 4) contracts 改期协调列（reschedule_request jsonb + reschedule_count）。
-- 幂等可重复执行；本地增量已执行，云端须在 SQL Editor 按文件名顺序手工执行。

alter table public.demands add column if not exists pre_authorized_channel text;
alter table public.demands add column if not exists pre_authorized_at timestamptz;
alter table public.demands add column if not exists pre_authorized_amount numeric;
alter table public.demands add column if not exists target_provider_id uuid;
alter table public.demands add column if not exists rebook_from_contract_id uuid;

comment on column public.demands.pre_authorized_channel is '批12 A1极速预授权直签：预授权通道（mock=接单瞬间自动托管生效）';
comment on column public.demands.pre_authorized_at is '批12 预授权确认时刻（发单点击开启时落）';
comment on column public.demands.pre_authorized_amount is '批12 预授权金额（=发单价，托管生效金额锚）';
comment on column public.demands.target_provider_id is '批12 定向邀约目标服务方（保护期内仅其可接单）';
comment on column public.demands.rebook_from_contract_id is '批12 复约来源合同（沿用上次协议预填）';

create table if not exists public.favorite_providers (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  provider_id uuid not null references public.profiles(id) on delete cascade,
  last_contract_id uuid,
  note text,
  created_at timestamptz not null default now(),
  unique (user_id, provider_id)
);

alter table public.favorite_providers enable row level security;

drop policy if exists favorite_providers_select_own on public.favorite_providers;
create policy favorite_providers_select_own on public.favorite_providers
  for select to authenticated using (auth.uid() = user_id);
drop policy if exists favorite_providers_insert_own on public.favorite_providers;
create policy favorite_providers_insert_own on public.favorite_providers
  for insert to authenticated with check (auth.uid() = user_id);
drop policy if exists favorite_providers_update_own on public.favorite_providers;
create policy favorite_providers_update_own on public.favorite_providers
  for update to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);
drop policy if exists favorite_providers_delete_own on public.favorite_providers;
create policy favorite_providers_delete_own on public.favorite_providers
  for delete to authenticated using (auth.uid() = user_id);

comment on table public.favorite_providers is '批12 收藏信赖服务者（再次约 TA 复约入口数据源）';

create table if not exists public.recurring_plans (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null,
  provider_id uuid not null,
  source_demand_id uuid,
  last_contract_id uuid,
  title text not null default '',
  category text not null default '',
  frequency text not null check (frequency in ('weekly', 'biweekly', 'monthly')),
  total_cycles int not null check (total_cycles between 2 and 12),
  completed_cycles int not null default 0,
  amount_per_cycle numeric not null default 0,
  next_run_at timestamptz,
  status text not null default 'active' check (status in ('active', 'paused', 'cancelled', 'completed')),
  config_snapshot jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

alter table public.recurring_plans enable row level security;

-- 注：管理员经服务端 service 客户端读写（绕 RLS），策略只列当事双方，
-- 故不依赖 public.is_admin() 辅助函数（部分环境未定义该函数）。
drop policy if exists recurring_plans_select_parties on public.recurring_plans;
create policy recurring_plans_select_parties on public.recurring_plans
  for select to authenticated
  using (auth.uid() = customer_id or auth.uid() = provider_id);
drop policy if exists recurring_plans_update_parties on public.recurring_plans;
create policy recurring_plans_update_parties on public.recurring_plans
  for update to authenticated
  using (auth.uid() = customer_id or auth.uid() = provider_id)
  with check (auth.uid() = customer_id or auth.uid() = provider_id);

comment on table public.recurring_plans is '批12 周期性订阅服务契约（按次托管、不捆绑巨款；逐期合同由结算/到期触发器生成）';

alter table public.contracts add column if not exists reschedule_request jsonb;
alter table public.contracts add column if not exists reschedule_count int not null default 0;

comment on column public.contracts.reschedule_request is '批12 行前改期申请 {requestedBy,newStartsAt,reason,requestedAt,status}';
comment on column public.contracts.reschedule_count is '批12 已成功改期次数（上限 2 次）';
