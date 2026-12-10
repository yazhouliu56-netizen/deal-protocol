-- 20261211: 3B 合同协商闭环字段 + 互评表（增量 IF NOT EXISTS，本地已执行，云端手工同步）
--
-- contracts 新增：protocol_id（可被 getProtocol 解析的协议定义 id）/ ammo_id（弹药模板键）/
-- negotiation_status（NONE/DRAFT/PENDING_COUNTERPARTY_CONFIRM/LOCKED/VOIDED）/
-- negotiation_round（微调轮次，铁律 ≤1）/ terms_diff（结构化变更对比 JSON）/
-- modify_reason / modified_by / payment_deadline（付款倒计时）/
-- agreed_by_customer_at / agreed_by_provider_at（双方同意戳）。
-- contract_reviews：合同互评（同合同同评价人唯一，防重复评价）。

alter table public.contracts add column if not exists protocol_id text;
alter table public.contracts add column if not exists ammo_id text;
alter table public.contracts add column if not exists negotiation_status text not null default 'NONE';
alter table public.contracts add column if not exists negotiation_round integer not null default 0;
alter table public.contracts add column if not exists terms_diff jsonb;
alter table public.contracts add column if not exists modify_reason text;
alter table public.contracts add column if not exists modified_by uuid;
alter table public.contracts add column if not exists payment_deadline timestamptz;
alter table public.contracts add column if not exists agreed_by_customer_at timestamptz;
alter table public.contracts add column if not exists agreed_by_provider_at timestamptz;

create index if not exists contracts_payment_deadline_idx
  on public.contracts (payment_deadline) where fund_status = 'PENDING_HELD';

create table if not exists public.contract_reviews (
  id uuid primary key default gen_random_uuid(),
  contract_id uuid not null references public.contracts(id) on delete cascade,
  reviewer_id uuid not null,
  reviewee_id uuid not null,
  rating integer not null check (rating between 1 and 5),
  comment text,
  created_at timestamptz not null default now(),
  unique (contract_id, reviewer_id)
);

alter table public.contract_reviews enable row level security;

drop policy if exists "contract_reviews party read" on public.contract_reviews;
create policy "contract_reviews party read"
  on public.contract_reviews for select to authenticated
  using (reviewer_id = auth.uid() or reviewee_id = auth.uid());

comment on table public.contract_reviews is '合同互评：结算后双方各评一次，reviewer 唯一防重复';
comment on column public.contracts.terms_diff is '微调结构化对比 [{field,label,before,after,changeType}]';
comment on column public.contracts.payment_deadline is '付款倒计时截止：逾期未付合同作废、需求释放回 OPEN';
