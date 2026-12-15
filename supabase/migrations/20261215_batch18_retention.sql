-- Batch18：ETA 时间线（零新表，服务端派生）/ 服务档案唤醒 / 装备作品 / 三维迷雾评价
-- 1) profiles 增 gear_list（自带装备）与 portfolio_items（案例图+说明）
-- 2) order_reviews 增三维分项（可空，缺省跟随主星由前端写入）；内部定档不读此列
-- 3) review_display_batches 增三维均值快照列（仅批次上墙后对外）
-- 4) maintenance_reminders：到期唤醒幂等台账（每合同至多1次提醒，RLS 本人读写）
-- 5) ammo_templates.pricing_config.maintenanceCycleDays 种子默认回填（仅补缺失键）
-- 幂等：可重复执行

alter table public.profiles
  add column if not exists gear_list text[] not null default '{}',
  add column if not exists portfolio_items jsonb not null default '[]'::jsonb;

alter table public.order_reviews
  add column if not exists rating_punctuality int check (rating_punctuality is null or (rating_punctuality >= 1 and rating_punctuality <= 5)),
  add column if not exists rating_professionalism int check (rating_professionalism is null or (rating_professionalism >= 1 and rating_professionalism <= 5)),
  add column if not exists rating_cleanliness int check (rating_cleanliness is null or (rating_cleanliness >= 1 and rating_cleanliness <= 5));

alter table public.review_display_batches
  add column if not exists avg_punctuality double precision,
  add column if not exists avg_professionalism double precision,
  add column if not exists avg_cleanliness double precision;

create table if not exists public.maintenance_reminders (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  contract_id uuid not null references public.contracts(id) on delete cascade,
  sent_at timestamptz not null default now(),
  dismissed_at timestamptz,
  unique (user_id, contract_id)
);

create index if not exists idx_maintenance_reminders_contract on public.maintenance_reminders (contract_id);
create index if not exists idx_maintenance_reminders_user on public.maintenance_reminders (user_id);

alter table public.maintenance_reminders enable row level security;

drop policy if exists maintenance_reminders_self_select on public.maintenance_reminders;
create policy maintenance_reminders_self_select on public.maintenance_reminders
  for select using (
    user_id = auth.uid()
    or exists (select 1 from public.profiles where id = auth.uid() and role = 'admin')
  );

drop policy if exists maintenance_reminders_self_insert on public.maintenance_reminders;
create policy maintenance_reminders_self_insert on public.maintenance_reminders
  for insert with check (
    user_id = auth.uid()
    or exists (select 1 from public.profiles where id = auth.uid() and role = 'admin')
  );

drop policy if exists maintenance_reminders_self_update on public.maintenance_reminders;
create policy maintenance_reminders_self_update on public.maintenance_reminders
  for update using (
    user_id = auth.uid()
    or exists (select 1 from public.profiles where id = auth.uid() and role = 'admin')
  );

-- 保养周期种子默认（仅补缺失键，不覆盖后台已调值）
update public.ammo_templates
  set pricing_config = coalesce(pricing_config, '{}'::jsonb) || '{"maintenanceCycleDays": 30}'::jsonb
  where ammo_id = 'housekeeping-v1' and not (coalesce(pricing_config, '{}'::jsonb) ? 'maintenanceCycleDays');

update public.ammo_templates
  set pricing_config = coalesce(pricing_config, '{}'::jsonb) || '{"maintenanceCycleDays": 180}'::jsonb
  where ammo_id = 'appliance-repair-v1' and not (coalesce(pricing_config, '{}'::jsonb) ? 'maintenanceCycleDays');

update public.ammo_templates
  set pricing_config = coalesce(pricing_config, '{}'::jsonb) || '{"maintenanceCycleDays": 30}'::jsonb
  where ammo_id = 'care-companion-v1' and not (coalesce(pricing_config, '{}'::jsonb) ? 'maintenanceCycleDays');

update public.ammo_templates
  set pricing_config = coalesce(pricing_config, '{}'::jsonb) || '{"maintenanceCycleDays": 30}'::jsonb
  where ammo_id = 'massage-v1' and not (coalesce(pricing_config, '{}'::jsonb) ? 'maintenanceCycleDays');

update public.ammo_templates
  set pricing_config = coalesce(pricing_config, '{}'::jsonb) || '{"maintenanceCycleDays": 365}'::jsonb
  where ammo_id = 'renovation-v1' and not (coalesce(pricing_config, '{}'::jsonb) ? 'maintenanceCycleDays');
