/**
 * 统一退款计算（3B H9 收敛）：唯一权威 = 合同引擎 calcContractRefund
 * （按 contracts + 关联 ammo 投影的 refundRules 结算）。
 *
 * 收敛范围（有据可查的真实路径）：
 * - 合同取消/争议终止：orders PATCH 引擎 calcContractRefund（既有） ✓ 同核
 * - 发单取消（已接单）：有合同时改调本核（provider 补偿额），无合同时保留
 *   ETA 基准补偿（未托管、没有可退的托管款，属不同业务对象）
 * - 波次本地演示 refundByTier：纯本地假账，不涉及 DB 资金，不在收敛面
 * - 仲裁裁决额（verdict provider/customerAmount）：裁决 discretionary 结果，
 *   由 resolver 签发，不以规则核覆盖（保证同一规则路径结果一致，裁决路径除外）
 *
 * 本核只做 hoursBeforeStart 派生 + 委托，规则选择/守恒全在 calcContractRefund。
 */
import {
  calcContractRefund,
  type IContractProtocolDef,
} from "../order/contract-engine.ts";

export interface UnifiedRefundInput {
  protocolDef: IContractProtocolDef;
  serviceStage: number;
  amountYuan: number;
  /** 约定开始时间（ms）；缺省 = 不启用当日档限定。 */
  startsAtMs?: number | null;
  nowMs?: number;
}

export interface UnifiedRefundResult {
  provider: number;
  customer: number;
}

export function calculateUnifiedRefund(input: UnifiedRefundInput): UnifiedRefundResult {
  const { protocolDef, serviceStage, amountYuan, startsAtMs } = input;
  const nowMs = input.nowMs ?? Date.now();
  const hoursBeforeStart =
    startsAtMs != null && Number.isFinite(startsAtMs)
      ? (startsAtMs - nowMs) / 3_600_000
      : undefined;
  return calcContractRefund(protocolDef, serviceStage, amountYuan, hoursBeforeStart);
}

/** demands 状态 → 合同服务阶段序号（NOT_ACCEPTED0/ACCEPTED1/DEPARTED2/ARRIVED3/IN_PROGRESS4/DONE5）。 */
export function demandStatusToServiceStage(status: string): number {
  switch (status) {
    case "ASSIGNED":
      return 1;
    case "DEPARTED":
      return 2;
    case "ARRIVED":
      return 3;
    case "STARTED":
      return 4;
    case "COMPLETED":
      return 5;
    default:
      return 0;
  }
}
