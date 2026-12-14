-- 20261214 Batch11：注册/PII 安全收紧 + 接单雷达偏好列 + 三维动态抽佣策略入配置
-- 1) profiles 接单雷达偏好列（表 RLS 已启用，本迁移只加列）；
-- 2) users 遗留表手机号收紧：新增掩码/哈希检索列，存量明文行级掩码化（撞唯一则置 NULL 保外键行在）；
-- 3) platform_config.fees.commissionPolicy 种子（缺失才写，不覆盖管理员已调值）。
-- 幂等可重复执行；本地增量已执行，云端须在 SQL Editor 按文件名顺序手工执行。

alter table public.profiles add column if not exists accept_radius_km int;
alter table public.profiles add column if not exists min_budget_yuan numeric default 0;
alter table public.profiles add column if not exists quiet_hours text;
alter table public.profiles add column if not exists preferred_only boolean default false;
alter table public.profiles add column if not exists is_online boolean default true;

comment on column public.profiles.accept_radius_km is '接单雷达：辐射半径 km（3/5/10/20，0 或 NULL=全城）';
comment on column public.profiles.min_budget_yuan is '接单雷达：最低接单预算（元，低于此价的单不推送）';
comment on column public.profiles.quiet_hours is '接单雷达：免打扰时段 HH:MM-HH:MM（如 23:00-07:00，跨夜支持）';
comment on column public.profiles.preferred_only is '接单雷达：仅推送擅长标签命中的单';
comment on column public.profiles.is_online is '接单雷达总开关：false 时不进推送池（同步 provider_categories.is_online）';

alter table public.users add column if not exists phone_masked text;
alter table public.users add column if not exists phone_hash text;

comment on column public.users.phone_masked is '批11：遗留表手机号掩码（138****1234），明文不留存';
comment on column public.users.phone_hash is '批11：手机号 SHA-256 检索摘要（hex），供按号检索不存明文';

-- 存量回填掩码+哈希（11 位纯数字号口径；已掩码行不动）
update public.users
set phone_masked = case
      when phone ~ '^\d{11}$' then left(phone, 3) || '****' || right(phone, 4)
      when phone like '%*%' then phone
      else phone
    end,
    phone_hash = case
      when phone ~ '^\d{11}$' then encode(sha256(convert_to(phone, 'UTF8')), 'hex')
      else phone_hash
    end
where phone is not null and phone <> '' and phone_masked is null;

-- 存量明文逐行掩码化进 phone 列：唯一索引撞号的置 NULL（底座行保留，手机号在 users 只是冗余列）
do $$
declare r record;
begin
  for r in select id, phone from public.users where phone ~ '^\d{11}$' loop
    begin
      update public.users set phone = left(r.phone, 3) || '****' || right(r.phone, 4) where id = r.id;
    exception when unique_violation then
      update public.users set phone = null where id = r.id;
    end;
  end loop;
end $$;

-- 三维动态抽佣策略入 platform_config（仅缺失时写入默认策略，已有手工值不覆盖）
update public.platform_config
set config = jsonb_set(config, '{fees,commissionPolicy}', '{
  "functionalRate": 0.11,
  "experientialRate": 0.16,
  "hybridRate": 0.14,
  "highRiskUplift": 0.015,
  "highTicketThresholdYuan": 1000,
  "highTicketExcessRateFactor": 0.5,
  "capYuanPerOrder": 300
}'::jsonb, true)
where id = 'singleton'
  and not (config->'fees' ? 'commissionPolicy');
