-- 20270107: 抽佣复约/混合档保底对齐 —— 刷新 platform_config.fees.commissionPolicy（第3梯队 3-2 刀）。
-- 变更点（其余键与 20270106 新标准同值）：hybridRate 0.09→0.13（与功能上门档对齐）；
-- 复约三档 repeatMidCapRate 0.075→0.10、repeatFloorRate 0.05→0.08、repeatFloorRateR3 0.07→0.10，
-- 使熟客复约有效费率与会员保底线（8%/R3 10%）同线、绝不跌穿。
-- 幂等：仅合并 commissionPolicy 键内字段（新值覆盖、未知键保留），fees 其余键与 config 其余结构不动；
-- 无 singleton 行时按 20261227 结构插入默认行；config 为历史 JSON 字符串形状时先解析为对象再合并。
-- 须在 20270106 之后执行；严禁触碰历史迁移本体。

do $$
declare
  new_policy jsonb := '{"onlineRate":0.12,"functionalRate":0.13,"experientialRate":0.15,"hybridRate":0.13,"midTierRate":0.065,"midTierRateR3":0.07,"largeTierRate":0.035,"largeTierRateR3":0.04,"tier1ThresholdYuan":500,"tier2ThresholdYuan":2000,"capYuanPerOrder":450,"largeProjectThresholdYuan":20000,"largeProjectCapYuan":3000,"repeatMidCapRate":0.1,"repeatFloorRate":0.08,"repeatFloorRateR3":0.1,"directRate":0.06,"directCapYuan":250,"ledgerBaseShare":0.5,"ledgerSupplyShare":0.25,"ledgerDemandShare":0.25,"highRiskUplift":0,"highTicketThresholdYuan":500,"highTicketExcessRateFactor":1}'::jsonb;
  existing jsonb;
  merged jsonb;
begin
  select config into existing from public.platform_config where id = 'singleton';
  if not found then
    insert into public.platform_config (id, config)
    values ('singleton', jsonb_build_object('fees', jsonb_build_object('commissionPolicy', new_policy)));
    raise notice '20270107: inserted singleton platform_config with aligned commissionPolicy';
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
    raise notice '20270107: commissionPolicy hybrid/repeat aligned to floor';
  end if;
end $$;
