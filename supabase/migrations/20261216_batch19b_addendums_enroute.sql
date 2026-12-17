-- Batch19B：合同增项单（Change Order 2.0）+ 检测费钱包类型
-- contract_addendums：现场勘验增项/材料申请独立单据（不混 demands 主单），三路透明处置落在本表状态机。

create table if not exists public.contract_addendums (
  id uuid primary key default gen_random_uuid(),
  contract_id uuid not null references public.contracts(id) on delete cascade,
  requested_by uuid not null,
  extra_labor_yuan numeric(12,2) not null default 0 check (extra_labor_yuan >= 0),
  extra_material_yuan numeric(12,2) not null default 0 check (extra_material_yuan >= 0),
  total_extra_yuan numeric(12,2) not null default 0 check (total_extra_yuan >= 0),
  inspection_fee_yuan numeric(12,2) not null default 0 check (inspection_fee_yuan >= 0),
  reason text not null default '',
  damage_photos jsonb not null default '[]'::jsonb,
  receipt_photos jsonb not null default '[]'::jsonb,
  ai_price_check jsonb not null default '{}'::jsonb,
  status text not null default 'pending'
    check (status in ('pending', 'accepted_paid', 'declined_inspection_settled', 'rejected')),
  created_at timestamptz not null default now(),
  resolved_at timestamptz
);

create index if not exists idx_contract_addendums_contract
  on public.contract_addendums (contract_id, created_at desc);
create index if not exists idx_contract_addendums_status
  on public.contract_addendums (status);

alter table public.contract_addendums enable row level security;

drop policy if exists contract_addendums_party_select on public.contract_addendums;
create policy contract_addendums_party_select on public.contract_addendums
  for select using (
    exists (
      select 1 from public.contracts c
      where c.id = contract_addendums.contract_id
        and (c.customer_id = auth.uid() or c.provider_id = auth.uid())
    )
    or exists (select 1 from public.profiles where id = auth.uid() and role = 'admin')
  );

drop policy if exists contract_addendums_provider_insert on public.contract_addendums;
create policy contract_addendums_provider_insert on public.contract_addendums
  for insert with check (
    requested_by = auth.uid()
    and exists (
      select 1 from public.contracts c
      where c.id = contract_addendums.contract_id and c.provider_id = auth.uid()
    )
  );

drop policy if exists contract_addendums_party_update on public.contract_addendums;
create policy contract_addendums_party_update on public.contract_addendums
  for update using (
    exists (
      select 1 from public.contracts c
      where c.id = contract_addendums.contract_id
        and (c.customer_id = auth.uid() or c.provider_id = auth.uid())
    )
    or exists (select 1 from public.profiles where id = auth.uid() and role = 'admin')
  );

-- wallet_logs.type 白名单增补 inspection_fee（检测费结清入账；其余沿现役全集只增不删）
alter table public.wallet_logs drop constraint if exists wallet_logs_type_check;
alter table public.wallet_logs add constraint wallet_logs_type_check
  check (type in (
    'payout', 'platform_fee', 'withdrawal', 'withdrawal_freeze',
    'split_instruction',
    'MILESTONE_PAYOUT', 'SLA_RELEASE', 'CHECKPOINT_RELEASE',
    'milestone_payout', 'sla_release', 'checkpoint_release',
    'satisfaction_base', 'satisfaction_hold_release',
    'withdrawal_payout', 'withdrawal_refund', 'withdrawal_fee',
    'dispute_settlement', 'REFERRAL_REWARD', 'quality_bonus', 'inspection_fee', 'buddy_deposit_refund', 'voucher_subsidy', 'buddy_deposit_forfeit'
  ));

do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'contract_addendums'
  ) then
    alter publication supabase_realtime add table public.contract_addendums;
  end if;
exception when others then
  raise notice 'contract_addendums realtime add skipped: %', sqlerrm;
end $$;
