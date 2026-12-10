-- 20261210: Phase 0 安全止血 F-01 — p2p_broadcast 匿名权限收紧
--
-- 背景（docs/AUDIT-2026-12-09.md §2 F-01 / §7 Phase 0）：20260814_01 给 anon 开了
-- 整表 SELECT/INSERT/UPDATE(true)，而该表单行 JSONB 存的是整个 WaveBundle
-- （waves/claims/IM/危机记录/保单/评价）。前端包内公开 anon key 人手可得，
-- 等于任何匿名者可读走/改写真包。探针实证：anon 可读 24 行。
--
-- 本迁移：撤销 anon 与 authenticated 对该表的全部权限并删除放行策略；
-- RLS 保持开启且不新增放行策略 → 仅 service_role（服务端，绕 RLS）可达。
-- 浏览器端 anon 传输通道读写被拒后走既定降级路径切本地通道
-- （src/adapters/p2p/supabase.ts degrade），单机演示不受影响；
-- 跨设备同步须待后续"已鉴权通道"重设计（见审计 §7 阶段 2/5），不得回开 anon。
--
-- 应用方式：与既往云端 DDL 一致，须在 Supabase SQL Editor 手工执行本文件
-- （本文件入仓仅作迁移留痕，未经 db push 自动上云）。

alter table public.p2p_broadcast enable row level security;

drop policy if exists "p2p anon read" on public.p2p_broadcast;
drop policy if exists "p2p anon insert" on public.p2p_broadcast;
drop policy if exists "p2p anon update" on public.p2p_broadcast;

revoke all on public.p2p_broadcast from anon, authenticated;
grant all on public.p2p_broadcast to service_role;

-- 写通道 RPC（SECURITY DEFINER 则绕 RLS，须同步收权）：函数签名以客户端调用为准
-- （p_id text, p_next jsonb）；函数不存在的环境静默跳过。
do $$
begin
  execute 'revoke all on function public.p2p_merge_write(text, jsonb) from public, anon, authenticated';
exception
  when undefined_function then null;
  when undefined_object then null;
end $$;

comment on table public.p2p_broadcast is
  'Phase0 F-01 锁定：anon/authenticated 无权限，仅 service_role；浏览器演示走本地降级通道，跨端同步待鉴权通道重设计';
