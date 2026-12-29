/**
 * 工作台状态文案（3C）：英文枚举 → 人话标签集中收容，页面只消费不拼字符串。
 */

export const DEMAND_STATUS_LABELS: Record<string, string> = {
  PENDING: "处理中",
  OPEN: "大厅开放（待接单）",
  BOOKED: "已预约（待接单）",
  MATCHED: "已匹配（待确认）",
  ASSIGNED: "已接单（待付款）",
  DEPARTED: "服务方已出发",
  ARRIVED: "服务方已到达",
  STARTED: "服务进行中",
  COMPLETED: "已完工（待验收）",
  CANCELLED: "已取消",
};

export const FUND_STATUS_LABELS: Record<string, string> = {
  // 8A：PENDING 与 PENDING_HELD 不再同译（原同为"待付款暂存"造成状态误读）。
  PENDING: "待接单",
  PENDING_HELD: "待付款到平台暂存",
  HELD: "已付款到平台暂存（服务进行中）",
  COMPLETED: "已完成（待结算）",
  SATISFACTION_HELD: "满意度暂存（结算中）",
  SETTLED: "已结算",
  CANCELLED: "已作废",
  DISPUTED: "争议中",
};

export const NEGOTIATION_LABELS: Record<string, string> = {
  NONE: "未进入协商",
  DRAFT: "草稿（尚未修改约定）",
  PENDING_COUNTERPARTY_CONFIRM: "修改约定待对方确认",
  LOCKED: "已锁定",
  VOIDED: "已作废",
};

export const MILESTONE_LABELS: Record<string, string> = {
  PENDING: "未开始",
  HELD: "平台暂存中",
  SUBMITTED: "已交验（待放款）",
  RELEASED: "已放款",
  REFUNDED: "已退款",
};

export const RISK_LABELS: Record<string, string> = {
  low: "低风险",
  medium: "中风险",
  high: "高风险（需证照）",
};

export function verificationLabel(status: string | null | undefined): string {
  switch (status) {
    case "approved":
      return "已实名认证";
    case "pending":
      return "实名审核中";
    case "rejected":
      return "实名认证被拒";
    default:
      return "未实名认证";
  }
}

/** 状态兜底：任何未收录枚举一律显示此文案，严禁英文原码上屏（4A 黑话清零）。 */
export const UNKNOWN_STATUS_LABEL = "状态处理中";

/** 技能准入人话标签（4A：消灭 CERT_REQUIRED / OPEN 原码上屏）。 */
export function skillGateLabel(gate: string | null | undefined, risk: string | null | undefined): string {
  if (gate === "CERT_REQUIRED" || risk === "high") return "需补充资质证明";
  return "可接常规需求";
}

/**
 * 付款到平台暂存按钮文案（4A 环境感知）：
 * mock 通道 → 温柔提示本地测试；真实通道 → 正式平台保障文案，绝不混入"模拟"。
 */
export function payActionLabel(isMockChannel: boolean, amountLabel: string): string {
  return isMockChannel
    ? `模拟付款到平台暂存（本地测试通道）¥${amountLabel}`
    : `全款付款到平台安全暂存 ¥${amountLabel}`;
}

/** 倒计时格式化：≤0 → 已超时；≥1天 → 天时分；否则 时:分:秒。 */
export function formatCountdown(msLeft: number): string {
  if (!Number.isFinite(msLeft) || msLeft <= 0) return "已超时";
  const totalSec = Math.floor(msLeft / 1000);
  const d = Math.floor(totalSec / 86400);
  const h = Math.floor((totalSec % 86400) / 3600);
  const mi = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (d > 0) return `${d}天 ${h}小时 ${mi}分`;
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${pad(h)}:${pad(mi)}:${pad(s)}` : `${pad(mi)}:${pad(s)}`;
}

export interface StageDiffRow {
  index: number;
  status: "added" | "removed" | "changed" | "same";
  before?: { title: string; weightPct?: number; amountYuan?: number };
  after?: { title: string; weightPct?: number; amountYuan?: number };
}

function stageLite(s: unknown): StageDiffRow["before"] {
  if (!s || typeof s !== "object") return undefined;
  const o = s as Record<string, unknown>;
  return {
    title: String(o.title ?? ""),
    weightPct: typeof o.weightPct === "number" ? o.weightPct : undefined,
    amountYuan: typeof o.amountYuan === "number" ? o.amountYuan : undefined,
  };
}

/** 模块3 分期逐期对齐：按索引对齐新旧计划，标出新增/删除/调整。 */
export function diffStageRows(before: unknown, after: unknown): StageDiffRow[] {
  const b = Array.isArray(before) ? before.map(stageLite) : [];
  const a = Array.isArray(after) ? after.map(stageLite) : [];
  const max = Math.max(b.length, a.length);
  const rows: StageDiffRow[] = [];
  for (let i = 0; i < max; i++) {
    const bv = b[i];
    const av = a[i];
    if (bv && !av) rows.push({ index: i, status: "removed", before: bv });
    else if (!bv && av) rows.push({ index: i, status: "added", after: av });
    else if (bv && av) {
      const changed = bv.title !== av.title || bv.weightPct !== av.weightPct || bv.amountYuan !== av.amountYuan;
      rows.push({ index: i, status: changed ? "changed" : "same", before: bv, after: av });
    }
  }
  return rows;
}

/** 变更对比值格式化：对象（分期计划等）摘要化，标量直示。 */
export function formatDiffValue(v: unknown): string {
  if (v === null || v === undefined) return "（空）";
  if (typeof v === "string") return v || "（空）";
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  if (Array.isArray(v)) {
    return v
      .map((item) => {
        if (item && typeof item === "object") {
          const o = item as Record<string, unknown>;
          const bits = [o.title, o.weightPct !== undefined ? `${o.weightPct}%` : null, o.amountYuan !== undefined ? `¥${o.amountYuan}` : null]
            .filter(Boolean)
            .join(" · ");
          return bits || JSON.stringify(item);
        }
        return String(item);
      })
      .join("；");
  }
  return JSON.stringify(v);
}
