-- Batch15 终极安全护盾增量迁移（本地已执行验证；云端发版窗口按文件名顺序补齐）：
-- 1) review_display_batches：对外展示快照（内部 credit_score 实时真值不变，展示分只认批次快照）
-- 2) order_reviews.display_batch_id / private_feedback / hidden_at：批次上墙归属、私密反馈（永不对外）、申诉屏蔽
-- 3) contracts.settled_at：结案时间戳（24h 门牌隐藏 / 48h 锁聊的权威计时起点）
-- 4) user_blocks：双向拉黑（RLS 本人读写）
-- 5) safety_shares：亲友免登录行程令牌（service-only）
-- 6) review_appeals：报复差评申诉（本人提交/读取，管理员经 service 复核裁决）

alter table public.contracts
  add column if not exists settled_at timestamptz;

update public.contracts
  set settled_at = updated_at
  where fund_status = 'SETTLED' and settled_at is null;

alter table public.order_reviews
  add column if not exists display_batch_id uuid,
  add column if not exists private_feedback text,
  add column if not exists hidden_at timestamptz;

create table if not exists public.review_display_batches (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  avg_rating numeric,
  review_count int not null default 0,
  good_rate numeric,
  credit_display numeric,
  visible_at timestamptz not null,
  created_at timestamptz not null default now()
);

create index if not exists idx_review_display_batches_user_visible
  on public.review_display_batches (user_id, visible_at desc);

create table if not exists public.user_blocks (
  id uuid primary key default gen_random_uuid(),
  blocker_id uuid not null,
  blocked_id uuid not null,
  created_at timestamptz not null default now(),
  unique (blocker_id, blocked_id)
);

create table if not exists public.safety_shares (
  token text primary key,
  user_id uuid not null,
  contract_id uuid not null,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

create table if not exists public.review_appeals (
  id uuid primary key default gen_random_uuid(),
  review_id uuid not null,
  appellant_id uuid not null,
  reason text not null,
  ai_advice jsonb,
  status text not null default 'pending',
  decided_by uuid,
  decided_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists idx_review_appeals_review on public.review_appeals (review_id);

-- RLS：批次快照仅 service 读写（对外一律经服务端白名单 DTO 出境）
alter table public.review_display_batches enable row level security;
-- RLS：亲友令牌仅 service 读写（公开页服务端校验令牌后脱敏渲染）
alter table public.safety_shares enable row level security;

-- RLS：拉黑本人读写（blocker_id = auth.uid()）
alter table public.user_blocks enable row level security;
drop policy if exists user_blocks_self_select on public.user_blocks;
create policy user_blocks_self_select on public.user_blocks
  for select using (blocker_id = auth.uid());
drop policy if exists user_blocks_self_insert on public.user_blocks;
create policy user_blocks_self_insert on public.user_blocks
  for insert with check (blocker_id = auth.uid());
drop policy if exists user_blocks_self_delete on public.user_blocks;
create policy user_blocks_self_delete on public.user_blocks
  for delete using (blocker_id = auth.uid());

-- RLS：申诉本人提交/查看自己（裁决经 service 角色）
alter table public.review_appeals enable row level security;
drop policy if exists review_appeals_self_select on public.review_appeals;
create policy review_appeals_self_select on public.review_appeals
  for select using (appellant_id = auth.uid());
drop policy if exists review_appeals_self_insert on public.review_appeals;
create policy review_appeals_self_insert on public.review_appeals
  for insert with check (appellant_id = auth.uid());

-- 批15 补：紧急联系人关系与自动共享开关（表本体见 20260917_r9；本人写删策略补齐）
alter table public.emergency_contacts
  add column if not exists relation text,
  add column if not exists auto_share boolean not null default false;
drop policy if exists emergency_contacts_self_insert on public.emergency_contacts;
create policy emergency_contacts_self_insert on public.emergency_contacts
  for insert to authenticated with check (user_id = auth.uid());
drop policy if exists emergency_contacts_self_delete on public.emergency_contacts;
create policy emergency_contacts_self_delete on public.emergency_contacts
  for delete to authenticated using (user_id = auth.uid());
