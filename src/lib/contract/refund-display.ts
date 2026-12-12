/**
 * 退款条款人话分组（8A）：按责任方分两组、阶段语义名、按本单金额折算实数。
 * 消费权威规则数组（存量快照无 faultParty 时按口径推断），展示与 calcContractRefund 同源择条。
 * 纯函数：不排序副作用、不改入参；阶段 >4 的孤儿行（存量 stage 5）直接丢弃。
 */

export interface RefundRuleLike {
  stage?: number;
  customerGets?: string;
  providerRatio?: number;
  providerMax?: number;
  withinHours?: number;
  faultParty?: "customer" | "provider";
}

export interface RefundDisplayItem {
  stage: number;
  stageLabel: string;
  withinHours?: number;
  fault: "customer" | "provider";
  outcomeText: string;
}

export interface RefundGroups {
  customerFault: RefundDisplayItem[];
  providerFault: RefundDisplayItem[];
}

const STAGE_LABELS: Record<number, string> = {
  0: "接单前取消",
  1: "接单后、出发前",
  2: "已出发在途中",
  3: "已到达现场",
  4: "服务进行中",
};

export function refundStageLabel(stage: number): string {
  return STAGE_LABELS[stage] ?? `第${stage}阶段`;
}

function inferFault(r: RefundRuleLike): "customer" | "provider" {
  if (r.faultParty === "provider" || r.faultParty === "customer") return r.faultParty;
  // 存量推断：带 ¥ 封顶的定时档必为需求方爽约赔车马费；定时全退必为服务方爽约。
  if (r.withinHours != null && r.providerMax != null) return "customer";
  if (r.withinHours != null && r.customerGets === "all") return "provider";
  return "customer";
}

function providerAmount(r: RefundRuleLike, amountYuan?: number): number | undefined {
  if (amountYuan == null || !Number.isFinite(amountYuan) || amountYuan <= 0) return undefined;
  let v: number | undefined;
  if (r.providerRatio !== undefined) v = amountYuan * r.providerRatio;
  if (r.providerMax !== undefined) v = v === undefined ? Math.min(r.providerMax, amountYuan) : Math.min(v, r.providerMax);
  return v === undefined ? undefined : Math.round(v);
}

function outcomeText(r: RefundRuleLike, amountYuan?: number): string {
  if (r.customerGets === "all") return "全额退回";
  const amt = providerAmount(r, amountYuan);
  const pct = r.providerRatio !== undefined ? Math.round(r.providerRatio * 100) : undefined;
  if (pct !== undefined && r.providerMax !== undefined) {
    return `服务方得 ${pct}%（本单封顶¥${r.providerMax}${amt !== undefined ? `，实付约 ¥${amt}` : ""}），其余退需求方`;
  }
  if (pct !== undefined) {
    return `服务方得 ${pct}%${amt !== undefined ? `（本单约 ¥${amt}）` : ""}，其余退需求方`;
  }
  if (r.providerMax !== undefined) {
    return `服务方得 ¥${r.providerMax}${amt !== undefined && amt !== r.providerMax ? `（本单约 ¥${amt}）` : ""}，其余退需求方`;
  }
  return "按比例结算，其余退需求方";
}

export function buildRefundGroups(rules: unknown[] | undefined | null, amountYuan?: number): RefundGroups {
  const groups: RefundGroups = { customerFault: [], providerFault: [] };
  if (!Array.isArray(rules)) return groups;
  const seen = new Set<string>();
  const items: RefundDisplayItem[] = [];
  for (const raw of rules) {
    if (!raw || typeof raw !== "object") continue;
    const r = raw as RefundRuleLike;
    const stage = typeof r.stage === "number" ? r.stage : NaN;
    if (!Number.isFinite(stage) || stage < 0 || stage > 4) continue; // 丢弃阶段 5 孤儿等越界行
    const fault = inferFault(r);
    const text = outcomeText(r, amountYuan);
    const key = `${stage}|${r.withinHours ?? ""}|${fault}|${text}`;
    if (seen.has(key)) continue;
    seen.add(key);
    items.push({
      stage,
      stageLabel: refundStageLabel(stage),
      ...(r.withinHours != null ? { withinHours: r.withinHours } : {}),
      fault,
      outcomeText: text,
    });
  }
  items.sort((a, b) => a.stage - b.stage || (a.withinHours ?? 0) - (b.withinHours ?? 0));
  for (const it of items) {
    if (it.fault === "provider") groups.providerFault.push(it);
    else groups.customerFault.push(it);
  }
  return groups;
}

/** Markdown 渲染（协议正文生成用）：两段人话，与页面同源。 */
export function renderRefundMarkdown(rules: unknown[] | undefined | null, amountYuan?: number): string {
  const g = buildRefundGroups(rules, amountYuan);
  const line = (it: RefundDisplayItem) =>
    `- ${it.stageLabel}${it.withinHours ? `（开始前 ${it.withinHours} 小时内）` : ""}：${it.outcomeText}`;
  const parts: string[] = [];
  if (g.customerFault.length > 0) {
    parts.push("若需求方取消/违约：", ...g.customerFault.map(line));
  }
  if (g.providerFault.length > 0) {
    parts.push("若服务方爽约/违约：", ...g.providerFault.map(line));
  }
  return parts.length > 0 ? parts.join("\n") : "- 按平台标准规则退款（未服务全额退回）";
}
