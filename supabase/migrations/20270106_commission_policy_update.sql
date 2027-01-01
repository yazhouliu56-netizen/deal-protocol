-- 20270106: 抽佣新标准落地 —— 刷新 platform_config.fees.commissionPolicy（第3梯队 3-1 刀）。
-- 新标准与 base/pricing/commission DEFAULT_COMMISSION_POLICY 同值：纯线上 12% / 功能上门 13% /
-- 高保障 15% / 直签 6% 封顶 ¥250；边际 6.5%/3.5%、阈值 ¥500/¥2,000、封顶 ¥450/¥3,000 不变。
-- 幂等：仅合并 commissionPolicy 键内字段（新值覆盖、未知键保留），fees 其余键与 config 其余结构不动；
-- 无 singleton 行时按 20261227 结构插入默认行；config 为历史 JSON 字符串形状时先解析为对象再合并。
-- 须在 20261227（四维低佣切片A）之后执行；严禁触碰 20261227 历史迁移本体。

do $$
declare
  new_policy jsonb := '{"onlineRate":0.12,"functionalRate":0.13,"experientialRate":0.15,"hybridRate":0.09,"midTierRate":0.065,"midTierRateR3":0.07,"largeTierRate":0.035,"largeTierRateR3":0.04,"tier1ThresholdYuan":500,"tier2ThresholdYuan":2000,"capYuanPerOrder":450,"largeProjectThresholdYuan":20000,"largeProjectCapYuan":3000,"repeatMidCapRate":0.075,"repeatFloorRate":0.05,"repeatFloorRateR3":0.07,"directRate":0.06,"directCapYuan":250,"ledgerBaseShare":0.5,"ledgerSupplyShare":0.25,"ledgerDemandShare":0.25,"highRiskUplift":0,"highTicketThresholdYuan":500,"highTicketExcessRateFactor":1}'::jsonb;
  existing jsonb;
  merged jsonb;
begin
  select config into existing from public.platform_config where id = 'singleton';
  if not found then
    insert into public.platform_config (id, config)
    values ('singleton', jsonb_build_object('fees', jsonb_build_object('commissionPolicy', new_policy)));
    raise notice '20270106: inserted singleton platform_config with new commissionPolicy';
  else
    -- 历史双形状兼容：updateConfig 曾写入 JSON 字符串标量，先解析回对象再合并
    if existing is not null and jsonb_typeof(existing) = 'string' then
      existing := (existing #>> '{}')::jsonb;
    end if;
    merged := jsonb_set(
      coalesce(existing, '{}'::jsonb),
      '{fees,commissionPolicy}',
      coalesce(existing #> '{fees,commissionPolicy}', '{}'::jsonb) || new_policy,
      true
    );
    update public.platform_config
    set config = merged, updated_at = now()
    where id = 'singleton';
    raise notice '20270106: commissionPolicy merged to new standard';
  end if;
end $$;
