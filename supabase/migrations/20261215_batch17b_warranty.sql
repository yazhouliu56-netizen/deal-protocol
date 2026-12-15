-- Batch17B：售后质保期快照 + ¥0 隔离返修单
-- 1) contracts.warranty_expires_at：结算时按 terms.warrantyDays 快照落戳（此后只读此列+快照天数，禁读当前模板）
-- 2) warranty_claims：独立于 demands 的返修单（不占周额度/不触发诚意金/不进大厅/抽佣0/无需托管）
-- 3) ammo_templates.pricing_config.warrantyDays 种子默认回填（装修30/家电15/保洁7，其余品类缺省0=无质保）
-- 幂等：可重复执行（策略先 drop；回填仅补缺省键）

alter table public.contracts
  add column if not exists warranty_expires_at timestamptz;

create table if not exists public.warranty_claims (
  id uuid primary key default gen_random_uuid(),
  contract_id uuid not null references public.contracts(id) on delete cascade,
  customer_id uuid not null,
  provider_id uuid not null,
  reason text not null,
  photo_urls jsonb not null default '[]'::jsonb,
  status text not null default 'pending_response'
    check (status in (
      'pending_response','accepted','proof_submitted','completed',
      'rejected_unjustified','disputed_scope','closed_out_of_scope','expired_no_response'
    )),
  provider_reply text,
  provider_evidence_photos jsonb not null default '[]'::jsonb,
  completion_photos jsonb not null default '[]'::jsonb,
  completion_note text,
  ai_review jsonb,
  admin_decision text,
  decided_by uuid,
  response_deadline timestamptz not null default (now() + interval '48 hours'),
  created_at timestamptz not null default now(),
  resolved_at timestamptz
);

create index if not exists idx_warranty_claims_contract on public.warranty_claims (contract_id, created_at);
create index if not exists idx_warranty_claims_provider_status on public.warranty_claims (provider_id, status);
create index if not exists idx_warranty_claims_open_deadline on public.warranty_claims (status, response_deadline);

alter table public.warranty_claims enable row level security;

drop policy if exists warranty_claims_party_select on public.warranty_claims;
create policy warranty_claims_party_select on public.warranty_claims
  for select using (
    customer_id = auth.uid()
    or provider_id = auth.uid()
    or exists (select 1 from public.profiles where id = auth.uid() and role = 'admin')
  );

drop policy if exists warranty_claims_party_insert on public.warranty_claims;
create policy warranty_claims_party_insert on public.warranty_claims
  for insert with check (
    customer_id = auth.uid()
    or exists (select 1 from public.profiles where id = auth.uid() and role = 'admin')
  );

drop policy if exists warranty_claims_party_update on public.warranty_claims;
create policy warranty_claims_party_update on public.warranty_claims
  for update using (
    customer_id = auth.uid()
    or provider_id = auth.uid()
    or exists (select 1 from public.profiles where id = auth.uid() and role = 'admin')
  );

drop policy if exists warranty_claims_admin_delete on public.warranty_claims;
create policy warranty_claims_admin_delete on public.warranty_claims
  for delete using (
    exists (select 1 from public.profiles where id = auth.uid() and role = 'admin')
  );

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    begin
      alter publication supabase_realtime add table public.warranty_claims;
    exception when duplicate_object then
      null;
    end;
  end if;
end $$;

-- 模板质保天数种子默认（仅补缺失键，不覆盖后台已调值）
update public.ammo_templates
  set pricing_config = coalesce(pricing_config, '{}'::jsonb) || '{"warrantyDays": 30}'::jsonb
  where ammo_id = 'renovation-v1' and not (coalesce(pricing_config, '{}'::jsonb) ? 'warrantyDays');

update public.ammo_templates
  set pricing_config = coalesce(pricing_config, '{}'::jsonb) || '{"warrantyDays": 15}'::jsonb
  where ammo_id = 'appliance-repair-v1' and not (coalesce(pricing_config, '{}'::jsonb) ? 'warrantyDays');

update public.ammo_templates
  set pricing_config = coalesce(pricing_config, '{}'::jsonb) || '{"warrantyDays": 7}'::jsonb
  where ammo_id = 'housekeeping-v1' and not (coalesce(pricing_config, '{}'::jsonb) ? 'warrantyDays');
