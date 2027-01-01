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
import {
  resolvePricingDifficultyTier,
  type DifficultyFactors,
  type PricingBillingStyle,
  type PricingDifficultyTier,
} from "./difficulty-tiers.ts";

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
  /** 模块9 时空锚点：城市能级（tier1/tier2/tier3 或含"一线/二线/三四线"文本）。 */
  cityTier?: string | null;
  /** 模块9：夜间服务（22:00–06:00）。 */
  isNight?: boolean;
  /** 模块9：周末/节假日服务。 */
  isWeekendOrHoliday?: boolean;
  /** 模块9：上门距离公里数（纯线上为 0）。 */
  distanceKm?: number | null;
  /** 模块9：真实高敏风险档（模板 transferPolicy.riskTier，如 R3/R2 或 high）。 */
  riskTier?: string | null;
  /** 模块9：双价值模式（functional 功能刚需 / experiential 情绪体验 / hybrid 混合）。 */
  valueType?: string | null;
  /** 模块9 服务端注入：数据库模板定价基准（优先于静态词表）。 */
  templateBase?: { min: number; max: number; rec: number; label: string; floorYuan?: number; unitMinutes?: number } | null;
  /** 模块9 服务端注入：模板三档体验基准（pricing_config.experientialTiers）。 */
  templateTiers?: { comfort?: number; premium?: number; bespoke?: number } | null;
  /** 模块9 服务端注入：历史真实成交分位校准（样本达标才有）。 */
  marketCalibration?: {
    p25: number;
    p50: number;
    p75: number;
    n: number;
    /** 批19A 实时市场参考价（已含流拍校正；缺省回落 p50）。 */
    marketYuan?: number;
    flowUplift?: number;
    source?: "contracts" | "hourly_expectations" | "synthesized";
    hourlyMedian?: number | null;
  } | null;
  /** 批19A 恶劣天气信号：暴雨/暴雪/台风/极寒高温标识或布尔（预留天气适配口，命中追加 +20% 出勤补贴）。 */
  weatherSeverity?: string | boolean | null;
  /** 第3-2刀四维难度因子（长尾非标需求动态定档用，0–5；缺省不臆测）。 */
  difficultyFactors?: DifficultyFactors | null;
}

const SEVERE_WEATHER_LABELS: Array<{ test: RegExp; label: string }> = [
  { test: /rain|暴雨|大暴雨|特大暴雨/i, label: "暴雨" },
  { test: /snow|暴雪|大雪/i, label: "暴雪" },
  { test: /typhoon|台风|飓风/i, label: "台风" },
  { test: /extreme|极寒|极热|寒潮|高温|酷暑|heat|cold/i, label: "极寒/高温" },
];

/** 批19A 天气信号归一：命中恶劣天气回中文标签，未命中回 null（纯函数，适配口可替换为真实天气 API）。 */
export function normalizeSevereWeather(v?: string | boolean | null): string | null {
  if (v === true) return "恶劣天气";
  if (typeof v !== "string" || !v.trim()) return null;
  const hit = SEVERE_WEATHER_LABELS.find((w) => w.test.test(v));
  return hit ? hit.label : null;
}

export interface PriceSuggestion {
  minYuan: number;
  maxYuan: number;
  recommendedYuan: number;
  /** 平台合规地板价：低于此禁止发布。 */
  floorYuan: number;
  /** 逐条可解释计价依据（首条为基础价）。 */
  basis: string[];
  /** 模块9 情绪/体验型三档参考价（标准舒适 / 资深口碑 / 专属定制），地板价之上。 */
  experientialTiers?: { comfort: number; premium: number; bespoke: number };
  /** 模块9 历史成交参考文案（如"近期同类成交参考 ¥240~¥320（样本 12 单）"）。 */
  marketNote?: string;
  /** 批19A 实时市场参考价 P市场（已含流拍校正）。 */
  marketReferenceYuan?: number;
  /** 批19A 平台品质保障标准 +10% 溢价金额（P市场×10%）。 */
  qualityPremiumYuan?: number;
  /** 批19A 恶劣天气出勤补贴金额（+20%，全额归出勤服务方）。 */
  weatherSubsidyYuan?: number;
  /** 批19A 命中的恶劣天气标签（暴雨/暴雪/台风/极寒高温）。 */
  weatherLabel?: string;
  /** 第3-2刀四维统一定价档位（L1–L4；16 标准品类精确映射，长尾按四维因子动态定档）。 */
  difficultyTier?: PricingDifficultyTier;
  /** 档位中文标签（如「L2 专注 · 标准套餐」，供前端小标签展示）。 */
  tierLabel?: string;
  /** 计费方式：时长套餐锁总价 / 按项或综合一口价。 */
  billingStyle?: PricingBillingStyle;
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
  // 批19A 三大民生官方品类静态兜底（库模板优先，本地词表防漂移顺位在前）
  { test: /全屋整理|整理收纳|收纳整理|衣柜整理|断舍离/, range: { min: 180, max: 600, rec: 300, label: "全屋整理收纳", unitMinutes: 120 } },
  { test: /装机|电脑维修|主机组装|清灰换硅脂|系统重装/, range: { min: 80, max: 500, rec: 150, label: "电脑装机维修" } },
  { test: /宠物寄养|上门喂猫|遛狗|宠物喂养|猫狗寄养/, range: { min: 60, max: 300, rec: 120, label: "宠物寄养喂养", unitMinutes: 60 } },
  { test: /跑腿|取送|代买|同城配送/, range: { min: 30, max: 80, rec: 45, label: "同城跑腿" } },
  // 第4A刀陪伴专属行（¥100/小时起，与 companion 弹药时薪口径对齐；置于看护行前防「养老看护」误归半天档）
  { test: /养老陪伴|养老看护|上门养老|陪老人|老人陪伴/, range: { min: 100, max: 300, rec: 180, label: "养老陪伴（¥100/小时起）", unitMinutes: 60 } },
  { test: /聊天陪伴|线上陪聊|视频陪伴|陪聊|陪伴交友|陪玩|约拍/, range: { min: 100, max: 300, rec: 150, label: "聊天陪伴（¥100/小时起）", unitMinutes: 60 } },
  { test: /陪诊|护工|看护|照护|陪护/, range: { min: 180, max: 380, rec: 240, label: "看护陪诊（半天起）", unitMinutes: 240 } },
  // 第3-2刀补全标准品类专属行（16/16 全覆盖；置于装修/维修行前防「适老维修」误归通用维修档）
  { test: /适老|扶手安装|防滑改造|无障碍改造/, range: { min: 300, max: 2000, rec: 800, label: "适老改造安装", unitMinutes: 120 } },
  { test: /设计服务|平面设计|海报设计|视觉设计|品牌设计|包装设计|logo设计/i, range: { min: 200, max: 2000, rec: 600, label: "设计服务", unitMinutes: 120 } },
  { test: /组局|约局|拼桌|剧本杀|桌游|团建/, range: { min: 80, max: 300, rec: 160, label: "组局社交", unitMinutes: 120 } },
  { test: /视频剪辑|剪辑短视频|短视频剪辑|视频制作|剪辑/, range: { min: 150, max: 1500, rec: 400, label: "视频剪辑", unitMinutes: 120 } },
  { test: /文案写作|写文案|品牌文案|文案策划/, range: { min: 100, max: 1000, rec: 300, label: "文案写作", unitMinutes: 120 } },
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
  // 模块9 模板优先：服务端注入 templateBase 时以数据库模板为准，静态词表仅兜底
  const base: BaseRange = ctx.templateBase
    ? {
        min: ctx.templateBase.min,
        max: ctx.templateBase.max,
        rec: ctx.templateBase.rec,
        label: ctx.templateBase.label,
        ...(ctx.templateBase.unitMinutes ? { unitMinutes: ctx.templateBase.unitMinutes } : {}),
      }
    : (BASES.find((b) => b.test.test(corpus))?.range ?? GENERIC_BASE);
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
  let durationRatio = 1;
  if (durationMinutes !== null && durationMinutes > 0) {
    const ratio = Math.max(0.5, durationMinutes / unitMinutes);
    durationRatio = ratio;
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

  // 模块9 时空与风险锚点（显式入参才计价，缺省不臆测）
  const city = String(ctx.cityTier ?? "");
  if (/tier1|一线/.test(city)) add("一线城市消费系数 +20%", 1.2);
  else if (/tier2|二线/.test(city)) add("二线城市消费系数 +5%", 1.05);
  else if (/tier3|三四线|三线/.test(city)) add("三四线城市消费系数 -10%", 0.9);
  if (ctx.isNight) add("夜间服务（22:00–06:00）+25%", 1.25);
  if (ctx.isWeekendOrHoliday) add("周末/节假日服务 +15%", 1.15);
  const risk = String(ctx.riskTier ?? "").toUpperCase();
  // 模板 transferPolicy 档位序：R3（高敏，如看护/装修）> R2（按摩）> R1（跑腿低敏，不加价）
  if (risk === "HIGH" || risk === "R3") add("高敏持证门槛溢价 +15%", 1.15);
  else if (risk === "R2") add("持证门槛溢价 +8%", 1.08);
  const distKm = typeof ctx.distanceKm === "number" && Number.isFinite(ctx.distanceKm) ? Math.min(200, Math.max(0, ctx.distanceKm)) : 0;
  if (distKm > 5) {
    const travelFlat = Math.round((distKm - 5) * 10);
    flat += travelFlat;
    basis.push(`跨区上门约 ${distKm} 公里，返程成本 +¥${travelFlat}`);
  }

  let recommendedYuan = round5(base.rec * factor + flat);
  let minYuan = Math.max(5, round5((base.min * factor + flat) * 0.9));
  const maxYuan = round5((base.max * factor + flat) * 1.1);

  // 模块9 历史真实成交校准 → 批19A 实时市场参考价（时间衰减窗口/流拍校正由服务端注入）：
  // P推荐 = P市场 × 1.10（平台品质保障标准溢价）仅在无模板基准时生成移动（模板价仍为库内权威价，
  // 宪法 #4 不被样本漂移改价），但两种情形都在明细中拆清「实时市场参考」与「+10% 品质保障」。
  let marketNote: string | undefined;
  let marketReferenceYuan: number | undefined;
  let qualityPremiumYuan: number | undefined;
  const calib = ctx.marketCalibration;
  if (
    calib &&
    calib.p50 > 0 &&
    (calib.n >= 5 || calib.source === "hourly_expectations" || calib.source === "synthesized")
  ) {
    const marketYuan = calib.marketYuan && calib.marketYuan > 0 ? calib.marketYuan : calib.p50;
    marketReferenceYuan = Math.round(marketYuan * 100) / 100;
    const flowUp = typeof calib.flowUplift === "number" && calib.flowUplift > 1;
    marketNote =
      calib.source === "hourly_expectations"
        ? `同城同类目服务者期望基准聚合参考 ¥${calib.hourlyMedian ?? calib.p50}（样本 ${calib.n} 位，仅聚合数字）`
        : calib.source === "synthesized"
          ? `同城行情自动参考 ¥${calib.p25}~¥${calib.p75}（本地成交样本尚少，按城市能级与服务者期望时薪自动生成）`
          : `近期同类成交参考 ¥${calib.p25}~¥${calib.p75}（样本 ${calib.n} 单）`;
    basis.push(marketNote);
    basis.push(
      `实时市场参考 ¥${marketYuan}${flowUp ? "（近 14 天同类流拍率偏高，参考基准已温和上调 +10%）" : ""}`,
    );
    qualityPremiumYuan = round5(marketYuan * 0.1);
    // 批21：合成行情（启发式自动生成）只作透明参考、绝不移动推荐价（防样本缺席时规则因子如夜间加成被抹平）
    if (!ctx.templateBase && calib.source !== "synthesized") {
      recommendedYuan = round5(marketYuan * 1.1);
      basis.push(
        `平台品质保障标准 +10%（+¥${qualityPremiumYuan}，含实名持证核验、自带装备与完工整洁、质保服务）`,
      );
    } else {
      basis.push(
        "平台品质保障标准 +10%（含实名持证核验、自带装备与完工整洁、质保服务）已纳入模板标准价，实时市场价仅作透明参考",
      );
    }
    minYuan = Math.min(minYuan, Math.max(5, round5(calib.p25)));
  }

  // 地板价统一口径（第3-2刀）：静态地板 = 基准 min × 0.5（与种子 floorYuan=min×0.5 对齐，
  // 消除旧口径 min×0.9 再 ×0.5 的 0.45 漂移）；模板地板按时长等比缩放后取高，永不跌破。
  const templateFloor = ctx.templateBase?.floorYuan;
  const templateFloorScaled = templateFloor ? round5(templateFloor * durationRatio) : 0;
  const staticFloor = round5((base.min * factor + flat) * 0.5);
  const floorYuan = Math.max(5, staticFloor, templateFloorScaled);

  // 模块9 情绪/混合价值三档体验价（模板三档按整体因子缩放；最低不低于地板价）
  let experientialTiers: PriceSuggestion["experientialTiers"];
  if (ctx.valueType === "experiential" || ctx.valueType === "hybrid") {
    const tt = ctx.templateTiers;
    const scaleBase = tt?.comfort && tt.comfort > 0 ? tt.comfort : base.rec;
    const scale = scaleBase > 0 ? recommendedYuan / scaleBase : 1;
    const comfort = Math.max(floorYuan, round5((tt?.comfort ?? recommendedYuan) * (tt?.comfort ? scale : 1)));
    const premium = Math.max(comfort, round5((tt?.premium ?? recommendedYuan * 1.4) * (tt?.premium ? scale : 1)));
    const bespoke = Math.max(premium, round5((tt?.bespoke ?? recommendedYuan * 2) * (tt?.bespoke ? scale : 1)));
    experientialTiers = { comfort, premium, bespoke };
  }

  // 批19A 恶劣天气出勤补贴：命中信号透明追加 +20%（地板价不随天气抬升；补贴全额归出勤服务方，
  // 明细单列供结算侧识别不进抽佣基数——estimate 层价格展示即含此行）。预留天气适配口由服务端注入信号。
  const weatherLabel = normalizeSevereWeather(ctx.weatherSeverity);
  let weatherSubsidyYuan: number | undefined;
  if (weatherLabel) {
    weatherSubsidyYuan = round5(recommendedYuan * 0.2);
    recommendedYuan = round5(recommendedYuan * 1.2);
    basis.push(`恶劣天气出勤补贴 +20%（${weatherLabel}，+¥${weatherSubsidyYuan}，全额归出勤服务方）`);
  }

  // 第3-2刀四维统一定档：模板标签优先于类目文本解析；长尾无命中走四维因子动态定档
  const difficulty = resolvePricingDifficultyTier({
    category: ctx.templateBase?.label ?? ctx.category,
    factors: ctx.difficultyFactors,
    riskTier: ctx.riskTier,
  });
  basis.push(`难度档位 ${difficulty.tierLabel}`);

  return {
    minYuan,
    maxYuan: Math.max(maxYuan, recommendedYuan),
    recommendedYuan,
    floorYuan,
    basis,
    difficultyTier: difficulty.tier,
    tierLabel: difficulty.tierLabel,
    billingStyle: difficulty.billingStyle,
    ...(experientialTiers ? { experientialTiers } : {}),
    ...(marketNote ? { marketNote } : {}),
    ...(marketReferenceYuan != null ? { marketReferenceYuan } : {}),
    ...(qualityPremiumYuan != null ? { qualityPremiumYuan } : {}),
    ...(weatherSubsidyYuan != null ? { weatherSubsidyYuan } : {}),
    ...(weatherLabel ? { weatherLabel } : {}),
  };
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
