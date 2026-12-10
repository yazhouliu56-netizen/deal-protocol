-- 20261210: profiles 管理员策略自引用递归修复（本地库实测：authenticated 读 profiles
-- 报 "infinite recursion detected in policy for relation profiles"）
--
-- 根因："Admin full access profiles" 策略的 qual 里 EXISTS 子查询直查 profiles 本表，
-- 求值时再次触发同一策略 → 无限递归。所有走登录态读 profiles 的路径（资料页、
-- assign 实名核验等）都会中招。
--
-- 修法：管理员判定抽成 SECURITY DEFINER 小函数 is_admin_profile(uid)（以 owner
-- 身份查表绕过 RLS 自引用），策略改为调用该函数。语义不变：role='admin' 放行全部。
-- 入仓留痕；云端如存在同款策略（20260723 fix_admin_rls_rbac 产物），须同样执行。

create or replace function public.is_admin_profile(uid uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$ select exists (select 1 from public.profiles p where p.id = uid and p.role = 'admin') $$;

revoke all on function public.is_admin_profile(uuid) from public;
grant execute on function public.is_admin_profile(uuid) to anon, authenticated;

drop policy if exists "Admin full access profiles" on public.profiles;
create policy "Admin full access profiles"
  on public.profiles for all to public
  using (public.is_admin_profile(auth.uid()))
  with check (public.is_admin_profile(auth.uid()));
