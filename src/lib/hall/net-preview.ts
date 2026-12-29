import { computeCommission, type CommissionPolicy, type CommissionValueType } from "@/base/pricing/commission";

/** 大厅试算入参（列表行子集，DemandRow 结构兼容）。 */
export interface HallNetInput {
  title: string;
  valueType?: CommissionValueType;
  focus?: { scene?: string | null } | null;
  riskHigh?: boolean;
  commissionOverrideRate?: number | null;
  commissionRate?: number;
}

/**
 * 大厅预计到手试算（与接单确认弹窗/报价窗同源）：
 * 有策略走批20 四维引擎精确试算，无策略回落列表下发的扁平佣金率。
 */
export function hallNetPreviewFor(
  d: HallNetInput,
  amount: number,
  policy: CommissionPolicy | null | undefined,
): { fee: number; net: number; rate: number } {
  if (policy && amount > 0) {
    const bd = computeCommission(amount, {
      valueType: d.valueType,
      category: d.focus?.scene ?? d.title,
      riskTier: d.riskHigh ? "high" : null,
      policy,
      overrideRate: d.commissionOverrideRate ?? null,
    });
    return { fee: bd.commissionYuan, net: amount - bd.commissionYuan, rate: bd.effectiveRate };
  }
  const rate = d.commissionRate ?? 0;
  const fee = Math.round(amount * rate * 100) / 100;
  return { fee, net: amount - fee, rate };
}

/** 卡面区位兜底：优先列表脱敏 area，其次协议映射，最后「同城服务」保底文案。 */
export function hallCardArea(
  d: { area?: string | null; protocol_id?: string | null },
  areaByProtocol: Record<string, string>,
): string {
  return d.area ?? (d.protocol_id ? areaByProtocol[d.protocol_id] : null) ?? "同城服务";
}
