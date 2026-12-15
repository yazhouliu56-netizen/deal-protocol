-- Batch13 外科手术（体检报告施工）增量迁移（本地已执行验证；云端发版窗口按文件名顺序补齐）：
-- 1) contracts.stage_entered_at：SLA 神经复活的阶段起始时刻权威源（存量行默认 now()=自迁移起算，安全不误伤）
-- 2) profiles.habit_memory：跨会话习惯记忆三键 JSON（红线：不存地址/金额明细），本人 RLS 随 profiles 既有策略
-- 3) profiles/provider_categories.last_seen_at：服务方在线心跳（存量在线行回填 now()）
-- 4) rate_limit_buckets + consume_rate_limit：DB 原子限流（替代进程内 Map，三套合一）
-- 5) sms_verification_codes：DB 短信验证码（替代内存 Map，多实例共享）

alter table public.contracts
  add column if not exists stage_entered_at timestamptz not null default now();

alter table public.profiles
  add column if not exists habit_memory jsonb not null default '{}'::jsonb,
  add column if not exists last_seen_at timestamptz;

update public.profiles
  set last_seen_at = now()
  where is_online = true and last_seen_at is null;

alter table public.provider_categories
  add column if not exists last_seen_at timestamptz;

create table if not exists public.rate_limit_buckets (
  bucket_key text primary key,
  window_start timestamptz not null,
  count int not null default 0,
  reset_at timestamptz not null
);

create table if not exists public.sms_verification_codes (
  phone text primary key,
  code text not null,
  expires_at timestamptz not null,
  attempts int not null default 0,
  created_at timestamptz not null default now()
);

-- 内部表：仅 service_role 读写（RLS 启用且零公开策略，anon/authenticated 全拒）
alter table public.rate_limit_buckets enable row level security;
alter table public.sms_verification_codes enable row level security;

create or replace function public.consume_rate_limit(p_key text, p_window_ms int, p_max int)
returns table (allowed boolean, current_count int, reset_at timestamptz)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_now timestamptz := clock_timestamp();
  v_count int;
  v_reset timestamptz;
begin
  insert into public.rate_limit_buckets (bucket_key, window_start, count, reset_at)
  values (p_key, v_now, 1, v_now + make_interval(secs => p_window_ms / 1000.0))
  on conflict (bucket_key) do update set
    window_start = case when rate_limit_buckets.reset_at <= v_now then v_now else rate_limit_buckets.window_start end,
    count = case when rate_limit_buckets.reset_at <= v_now then 1 else rate_limit_buckets.count + 1 end,
    reset_at = case when rate_limit_buckets.reset_at <= v_now then v_now + make_interval(secs => p_window_ms / 1000.0) else rate_limit_buckets.reset_at end
  returning rate_limit_buckets.count, rate_limit_buckets.reset_at into v_count, v_reset;
  return query select v_count <= p_max, v_count, v_reset;
end;
$$;

revoke all on function public.consume_rate_limit(text, int, int) from public;
grant execute on function public.consume_rate_limit(text, int, int) to service_role;
