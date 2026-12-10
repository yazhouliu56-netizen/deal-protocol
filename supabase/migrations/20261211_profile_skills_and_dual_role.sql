-- 20261211: 3A 底座——个人技能档案列 + profiles.role 放宽 'both'（双身份字面值）
--
-- 1) profiles.role CHECK 放宽纳入 'both'：与 users 表既有取值对齐，
--    双身份用户字面落 both（解析层 src/lib/role.ts 亦将其展开为 demander+provider）。
-- 2) 个人技能档案列（Task1）：bio 简介 / skills 结构化标签(JSON 数组) /
--    service_areas 服务区域 / skills_risk_tier 风险分级 / skills_gate 接单门禁位 /
--    skills_audited_at 预审时刻。全部 IF NOT EXISTS 幂等叠加。
-- 3A 批次入仓；本地已增量执行，云端须 SQL Editor 手工执行后 profile 扩展字段才可写。

alter table public.profiles add column if not exists bio text;
alter table public.profiles add column if not exists skills jsonb;
alter table public.profiles add column if not exists service_areas text;
alter table public.profiles add column if not exists skills_risk_tier text;
alter table public.profiles add column if not exists skills_gate text;
alter table public.profiles add column if not exists skills_audited_at timestamptz;

alter table public.profiles drop constraint if exists profiles_role_check;
alter table public.profiles add constraint profiles_role_check
  check (role in ('user', 'demander', 'provider', 'both', 'admin'));

comment on column public.profiles.skills_risk_tier is 'LLM技能预审风险分级 low/medium/high（high=需证照门禁）';
comment on column public.profiles.skills_gate is '技能门禁位 OPEN/CERT_REQUIRED（CERT_REQUIRED 时接单 409）';
