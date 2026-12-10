/**
 * 合同条款差异计算（3B 纯核）：微调时逐项算出结构化变更对比 terms_diff。
 * 字段词表与中文标签集中在此（唯一收容点），路由层只消费结果。
 */

export interface TermChange {
  field: string;
  label: string;
  before: unknown;
  after: unknown;
  changeType: "modified" | "added";
}

/** 可微调字段 → 中文标签（negotiate 入参到 terms 键的映射由路由层组装，diff 只对已组装的新旧值）。 */
export const TERM_FIELD_LABELS: Record<string, string> = {
  amountYuan: "协议金额（元）",
  startsAt: "约定开始时间",
  stages: "分期计划",
  customNotes: "特别约定",
};

function valuesEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

/**
 * 对比新旧 terms 的可调字段，产出变更条目（无变更字段不入表）。
 * stages 按整体 JSON 比较（子项级细化由前端展示层展开）。
 */
export function computeTermsDiff(
  oldFields: Record<string, unknown>,
  newFields: Record<string, unknown>,
): TermChange[] {
  const diffs: TermChange[] = [];
  for (const [field, after] of Object.entries(newFields)) {
    if (after === undefined) continue;
    const before = oldFields[field];
    if (valuesEqual(before, after)) continue;
    diffs.push({
      field,
      label: TERM_FIELD_LABELS[field] ?? field,
      before: before ?? null,
      after,
      changeType: before === undefined || before === null ? "added" : "modified",
    });
  }
  return diffs;
}

/** 付款倒计时是否已过期（deadline 缺失视为不过期）。 */
export function isPaymentOverdue(
  paymentDeadline: string | null | undefined,
  nowMs: number,
): boolean {
  if (!paymentDeadline) return false;
  const t = Date.parse(paymentDeadline);
  return Number.isFinite(t) && nowMs > t;
}
