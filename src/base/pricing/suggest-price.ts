/**
 * 条件驱动参考估价纯引擎（10 批 Q6/Q7 → 11 批全因子联动）：行业基准 × 条件因子 × 服务时长等比
 * ＋ 合法附加交付要求加价 → 区间 + 建议价 + 逐条依据。纯函数：同输入同输出；不依赖运行时
 * （客户端卡片实时联动与服务端估价接口共用）。类目基准为本地轻量副本（与指南口径对齐）。
 * 合规铁律：违规附加要求（着装诱导/年龄限制等）一律排除计价，绝不为违规内容上浮价格。
 */
import { checkContentCompliance, isSoftPreferenceText } from "../safe/content-compliance.ts";
import {
  extractDurationMinutes,
  formatDurationMinutes,
  parseDurationMinutes,
} from "../order/publish-draft.ts";

export interface PricingContext {
  category?: string | null;
  /** 已收集引导值（key → 值文案），如 { careType: "术后康复护理", patientInfo: "卧床不能自理" }。 */
  guidedValues?: Record<string, string>;
  /** 自由文本（备注/描述），用于识别加急/包月等信号。 */
  note?: string | null;
  /** 11 批：用户手加的交付要求/协商补充条目（合法条目实时影响参考价）。 */
  extras?: string[];
  /** 11 批：显式服务时长（分钟），优先于文本解析。 */
  durationMinutes?: number;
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

interface BaseRange {
  min: number;
  max: number;
  rec: number;
  label: string;
  /** 按时计价品类的基准时长（分钟）；有时长数据时等比缩放。 */
  unitMinutes?: number;
}

const BASES: Array<{ test: RegExp; range: BaseRange }> = [
  { test: /跑腿|取送|代买|同城配送/, range: { min: 30, max: 80, rec: 45, label: "同城跑腿" } },
  { test: /陪诊|护工|看护|照护|陪护/, range: { min: 180, max: 380, rec: 240, label: "看护陪诊（半天起）", unitMinutes: 240 } },
  { test: /装修|施工|水电|刷墙|吊顶/, range: { min: 800, max: 20000, rec: 3000, label: "装修维修" } },
  { test: /按摩|推拿|理疗/, range: { min: 120, max: 240, rec: 160, label: "上门按摩", unitMinutes: 60 } },
  { test: /维修|空调|洗衣机|冰箱|热水器/, range: { min: 120, max: 400, rec: 180, label: "上门维修" } },
  { test: /保洁|家政|清洁|收纳|做饭/, range: { min: 120, max: 300, rec: 180, label: "家政保洁", unitMinutes: 120 } },
];
const GENERIC_BASE: BaseRange = { min: 100, max: 500, rec: 200, label: "通用服务" };

function round5(n: number): number {
  return Math.max(5, Math.round(n / 5) * 5);
}

/** 11 批：从引导值/备注/附加要求里提取真实服务时长（分钟）。duration 槽位纯数字与文本提及并采，取最大值防旧值残留低估。 */
export function resolveDurationMinutes(ctx: PricingContext): number | null {
  if (typeof ctx.durationMinutes === "number" && ctx.durationMinutes > 0) return Math.round(ctx.durationMinutes);
  const gv = ctx.guidedValues ?? {};
  let best: number | null = null;
  for (const [k, v] of Object.entries(gv)) {
    if (/duration|时长/i.test(k)) {
      const parsed = parseDurationMinutes(v);
      if (parsed !== null && (best === null || parsed > best)) best = parsed;
    }
  }
  const fromText = extractDurationMinutes([
    ctx.note ?? "",
    ...Object.values(gv),
    ...(ctx.extras ?? []),
  ]);
  if (fromText !== null && (best === null || fromText > best)) best = fromText;
  // 看护场景的陪护时段词（半天/一天）只在明确时段字段时折算，避免把「一天内送到」误作时长。
  if (best === null) {
    for (const [k, v] of Object.entries(gv)) {
      if (/companion|time|时段/i.test(k)) {
        const parsed = parseDurationMinutes(v);
        if (parsed !== null) best = parsed;
      }
    }
  }
  return best;
}

interface ExtraRule { re: RegExp; label: string; flat?: number; mult?: number }

const EXTRA_RULES: ExtraRule[] = [
  { re: /自带耗材|自备耗材|自带精油/, label: "自带耗材/精油", flat: 30 },
  { re: /自带工具|自备工具|自带设备/, label: "自带工具设备", flat: 30 },
  { re: /自带毛巾|自带被褥|自带床单/, label: "自带布草", flat: 20 },
  { re: /多人协作|双人服务|两个人|两人协作|多位师傅/, label: "多人协作", mult: 1.5 },
  { re: /深度清洁|额外工序|多道工序|加做/, label: "额外工序", flat: 50 },
  { re: /搬运|上下楼|大件搬/, label: "额外搬运", flat: 40 },
  { re: /质保延长|延长质保|质保\d+\s*年/, label: "质保延长", mult: 1.1 },
  { re: /加急|急需|马上|立刻/, label: "加急处理", mult: 1.3 },
  { re: /持证|证书|资质齐全/, label: "持证服务", flat: 20 },
];

export function suggestPrice(ctx: PricingContext): PriceSuggestion {
  const corpus = `${ctx.category ?? ""} ${ctx.note ?? ""} ${Object.values(ctx.guidedValues ?? {}).join(" ")}`;
  const base = BASES.find((b) => b.test.test(corpus))?.range ?? GENERIC_BASE;
  let factor = 1;
  let flat = 0;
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

  // 按摩类项目因子（时长改由下方等比联动，不再与时长双计）
  if (/全身推拿|全身SPA|全身spa|全身项目/i.test(joined)) add("全身项目 +15%", 1.15);
  if (/技师自带耗材/.test(joined)) { flat += 10; basis.push("自带耗材 +¥10"); }

  // 11 批时长真实等比 → 模块4 全品类地板缩放：无 unitMinutes 的品类以 120 分钟为基准时长，
  // 时长越长地板价等比抬升（360 分钟单的地板必须显著高于 60 分钟，禁止长时低价蒙混）。
  const durationMinutes = resolveDurationMinutes(ctx);
  const unitMinutes = base.unitMinutes ?? 120;
  if (durationMinutes !== null && durationMinutes > 0) {
    const ratio = Math.max(0.5, durationMinutes / unitMinutes);
    if (Math.abs(ratio - 1) > 0.01) {
      factor *= ratio;
      basis.push(`含 ${formatDurationMinutes(durationMinutes)}服务时长（基准 ${unitMinutes} 分钟等比）`);
    } else {
      basis.push(`服务时长 ${formatDurationMinutes(durationMinutes)}`);
    }
  }

  // 11 批合法附加交付要求：已知规则单独计价，未知条目按条聚合；12 批三级：hard 排除不计价，
  // 着装/年龄等场景偏好类条目（soft 模式）同样不加价（哪怕公开场景放行，偏好不构成成本加项）。
  const extras = (ctx.extras ?? []).map((s) => String(s ?? "").trim()).filter(Boolean);
  const legalExtras = extras.filter(
    (s) => checkContentCompliance(s, { category: ctx.category }).tier === "ok" && !isSoftPreferenceText(s),
  );
  const unknownExtras: string[] = [];
  for (const ex of legalExtras) {
    const hit = EXTRA_RULES.find((r) => r.re.test(ex));
    if (hit) {
      if (hit.flat) { flat += hit.flat; basis.push(`交付要求「${hit.label}」 +¥${hit.flat}`); }
      else if (hit.mult) add(`交付要求「${hit.label}」`, hit.mult);
    } else {
      unknownExtras.push(ex);
    }
  }
  if (unknownExtras.length > 0) {
    const f = unknownExtras.length * 50;
    flat += f;
    basis.push(`额外交付要求（${unknownExtras.length}项）：+¥${f}`);
  }

  // 通用信号
  if (/加急|急需|马上|立刻/.test(corpus) && !legalExtras.some((s) => /加急|急需|马上|立刻/.test(s))) add("加急单 +30%", 1.3);
  if (/对比照|对比照片/.test(corpus) || /对比照/.test(joined)) basis.push("完工对比照留痕（无额外计价）");
  if (/持证|证书|资质/.test(corpus)) basis.push("持证服务溢价已含");

  const recommendedYuan = round5(base.rec * factor + flat);
  const minYuan = Math.max(5, round5((base.min * factor + flat) * 0.9));
  const maxYuan = round5((base.max * factor + flat) * 1.1);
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
