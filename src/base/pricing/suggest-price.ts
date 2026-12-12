/**
 * 条件驱动参考估价纯引擎（10 批 Q6/Q7）：行业基准 × 条件因子 → 区间 + 建议价 + 逐条依据。
 * 纯函数：同输入同输出；不依赖运行时（客户端卡片与服务端门禁共用）。
 * 类目识别复用行业关键词（与 publish-draft 指南口径对齐的本地轻量副本，避免循环引用）。
 */

export interface PricingContext {
  category?: string | null;
  /** 已收集引导值（key → 值文案），如 { careType: "术后康复护理", patientInfo: "卧床不能自理" }。 */
  guidedValues?: Record<string, string>;
  /** 自由文本（备注/描述），用于识别加急/包月等信号。 */
  note?: string | null;
}

export interface PriceSuggestion {
  minYuan: number;
  maxYuan: number;
  recommendedYuan: number;
  /** 平台合规地板价：低于此禁止发布。 */
  floorYuan: number;
  /** 逐条可解释计价依据（首条为基础价）。 */
  basis: string[];
}

interface BaseRange { min: number; max: number; rec: number; label: string }

const BASES: Array<{ test: RegExp; range: BaseRange }> = [
  { test: /跑腿|取送|代买|同城配送/, range: { min: 30, max: 80, rec: 45, label: "同城跑腿" } },
  { test: /陪诊|护工|看护|照护|陪护/, range: { min: 180, max: 380, rec: 240, label: "看护陪诊（半天起）" } },
  { test: /装修|施工|水电|刷墙|吊顶/, range: { min: 800, max: 20000, rec: 3000, label: "装修维修" } },
  { test: /按摩|推拿|理疗/, range: { min: 120, max: 240, rec: 160, label: "上门按摩" } },
  { test: /维修|空调|洗衣机|冰箱|热水器/, range: { min: 120, max: 400, rec: 180, label: "上门维修" } },
  { test: /保洁|家政|清洁|收纳|做饭/, range: { min: 120, max: 300, rec: 180, label: "家政保洁" } },
];
const GENERIC_BASE: BaseRange = { min: 100, max: 500, rec: 200, label: "通用服务" };

function round5(n: number): number {
  return Math.max(5, Math.round(n / 5) * 5);
}

export function suggestPrice(ctx: PricingContext): PriceSuggestion {
  const corpus = `${ctx.category ?? ""} ${ctx.note ?? ""} ${Object.values(ctx.guidedValues ?? {}).join(" ")}`;
  const base = BASES.find((b) => b.test.test(corpus))?.range ?? GENERIC_BASE;
  let factor = 1;
  const basis: string[] = [`基础${base.label} ¥${base.rec}`];
  const add = (label: string, mult: number) => {
    factor *= mult;
    basis.push(label);
  };
  const gv = ctx.guidedValues ?? {};
  const joined = Object.values(gv).join("；");

  // 看护类条件因子
  if (/术后康复|术后护理/.test(joined) || /术后/.test(corpus)) add("术后康复护理 +20%", 1.2);
  if (/卧床|不能自理|失能|半失能/.test(joined) || /卧床|不能自理/.test(corpus)) add("卧床/失能协助 +50%", 1.5);
  if (/包月|住家|长期住家/.test(joined) || /包月|住家/.test(corpus)) add("包月住家（按月折算）", 18);
  else if (/连续几天|连续多天|连住/.test(joined)) add("连续多天 +60%", 1.6);

  // 物品/跑腿类
  if (/5kg以上|超重|大件/.test(joined)) add("超重/大件 +30%", 1.3);
  if (/易碎/.test(joined)) { factor += 0; basis.push("易碎品小心搬运 +¥10"); }
  if (/贵重/.test(joined)) basis.push("贵重物品保价关注");

  // 装修类
  if (/包工包料/.test(joined)) add("包工包料 +80%", 1.8);
  else if (/自带材料只人工|只做人工/.test(joined)) add("只人工（材料自备）-30%", 0.7);
  if (/高压|高空/.test(joined)) add("高敏持证作业 +25%", 1.25);

  // 按摩类
  if (/90分钟|90 分钟/.test(joined)) add("90分钟服务 +50%", 1.5);
  else if (/全身推拿/.test(joined)) add("全身项目 +15%", 1.15);
  if (/技师自带耗材/.test(joined)) basis.push("自带耗材 +¥10");

  // 通用信号
  if (/加急|急需|马上|立刻/.test(corpus)) add("加急单 +30%", 1.3);
  if (/对比照|对比照片/.test(corpus) || /对比照/.test(joined)) basis.push("完工对比照留痕（无额外计价）");
  if (/持证|证书|资质/.test(corpus)) basis.push("持证服务溢价已含");

  const recommendedYuan = round5(base.rec * factor);
  const minYuan = Math.max(5, round5(base.min * factor * 0.9));
  const maxYuan = round5(base.max * factor * 1.1);
  const floorYuan = Math.max(5, round5(minYuan * 0.5));
  return { minYuan, maxYuan: Math.max(maxYuan, recommendedYuan), recommendedYuan, floorYuan, basis };
}

export type BudgetGap =
  | { kind: "ok" }
  | { kind: "belowRange"; suggestion: PriceSuggestion }
  | { kind: "belowFloor"; suggestion: PriceSuggestion }
  | { kind: "aboveRange"; suggestion: PriceSuggestion };

/** 预算差距分级：低于地板禁发；低于下限×0.7 温和预警；高于上限×1.3 柔和提示。 */
export function classifyBudget(budgetYuan: number, s: PriceSuggestion): BudgetGap {
  if (!budgetYuan || budgetYuan <= 0) return { kind: "ok" };
  if (budgetYuan < s.floorYuan) return { kind: "belowFloor", suggestion: s };
  if (budgetYuan < s.minYuan * 0.7) return { kind: "belowRange", suggestion: s };
  if (budgetYuan > s.maxYuan * 1.3) return { kind: "aboveRange", suggestion: s };
  return { kind: "ok" };
}
