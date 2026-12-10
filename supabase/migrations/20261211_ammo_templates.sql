-- 20261211: 3A Task3 行业模板（弹药）持久化表 ammo_templates
--
-- 背景：动态生成的行业模板此前只活在进程内存池（factory DYNAMIC_AMMO_POOL），
-- 重启即失忆。本表让 /api/growth/ammo 与后台量产的十一维配置真正落 PostgreSQL，
-- 跃迁接口在注册表未命中时可按 ammoId 从本表加载（template-store loadAmmoTemplate）。
--
-- definition 存 IHolographicAmmoConfig 纯 JSON（装配输入，读取时经
-- registerDynamicAmmo 重新装配——不存已装配产物，避免函数型钩子序列化丢失）。
-- 读取：service_role 全量（服务端）；authenticated 仅 SELECT enabled 行做展示。
-- 写入：仅 service_role（无写策略 = 登录用户不可写）。
-- 3A 入仓；本地已增量执行，云端须 SQL Editor 手工执行。

create table if not exists public.ammo_templates (
  id uuid primary key default gen_random_uuid(),
  ammo_id text not null unique,
  category text not null,
  version text not null default '1.0.0',
  definition jsonb not null,
  source text not null default 'dynamic',
  enabled boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists ammo_templates_category_idx on public.ammo_templates (category);

alter table public.ammo_templates enable row level security;

drop policy if exists "ammo_templates authenticated read" on public.ammo_templates;
create policy "ammo_templates authenticated read"
  on public.ammo_templates for select to authenticated using (enabled);

comment on table public.ammo_templates is '行业模板配置持久化：definition=IHolographicAmmoConfig JSON，ammo_id 唯一';
