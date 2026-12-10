-- 20261211: demands 服务者更新策略纠偏（3B 冒烟实测：接单 CAS 恒 0 行）
--
-- 根因："Provider update assigned demands" 策略 qual 写成 auth.uid() = customer_id
-- （放行的是客户而非服务者），且接单瞬间 matched_provider_id 尚为 NULL，
-- 服务者按任何旧策略都更新不了行 → 抢单 CAS 永远零行 400、履约推进同样被拦。
--
-- 修法：using 放行「未被匹配（matched IS NULL，可被接单状态机 CAS 原子写入）或
-- 已是本人的匹配行」；with_check 强制写入后 matched_provider_id 必须是本人，
-- 服务者只能把单接成自己的、不能改他人已匹配单。通知管理员策略同步改走
-- 小写 'admin' 口径（旧口径为大写 'ADMIN' 与库内规范不符恒不命中）。
-- 本地已执行；云端须与同批 20261211_* 一并手工执行。

drop policy if exists "Provider update assigned demands" on public.demands;
create policy "Provider update assigned demands"
  on public.demands for update to public
  using (matched_provider_id is null or auth.uid() = matched_provider_id)
  with check (auth.uid() = matched_provider_id);

drop policy if exists "Admins have master control over notifications" on public.notifications;
create policy "Admins have master control over notifications"
  on public.notifications for all to authenticated
  using (exists (select 1 from public.profiles p where p.id = auth.uid() and p.role = 'admin'))
  with check (exists (select 1 from public.profiles p where p.id = auth.uid() and p.role = 'admin'));
