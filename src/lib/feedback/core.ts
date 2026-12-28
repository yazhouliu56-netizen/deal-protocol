/**
 * 第21批双边活水回馈纯核（无 IO，可单测）：
 * - 供给侧绩效：动态分配 = 全优池 × 本单成交额 ÷ 全站完美单成交额和（无单人封顶、首单即参）；
 * - 需求侧助力：水位调节阀 + 老友衰减（同家庭减半）+ 新人必砍 + 新手前3单高甜 + 暴击（双倍/极稀有全单，上限 ¥4,999）；
 * - 完美单口径、闭环互刷识别、同城超越百分比（只吃已生效批次快照均值）、城市行情合成启发式。
 * 合规红线：本文件为内部逻辑，界面文案禁用金融/博彩类敏感词（见敏感词专项检查）。
 */

export const FEEDBACK_CRIT_FREE_CAP_YUAN = 4999;
export const BOOST_WINDOW_HOURS = 72;
export const BOOST_COLD_WINDOW_HOURS = 2;
export const BOOST_BASE_RATE = 0.05;

const r2 = (n: number) => Math.round(n * 100) / 100;

/** UTC 周一 00:00 的 YYYY-MM-DD（周结对齐键）。 */
export function weekOfMs(ms: number): string {
  const d = new Date(ms);
  const day = (d.getUTCDay() + 6) % 7;
  const monday = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day));
  return monday.toISOString().slice(0, 10);
}

/** 自然周区间 [startIso, endIso)。 */
export function weekRangeIso(weekOf: string): { startIso: string; endIso: string } {
  const start = new Date(`${weekOf}T00:00:00.000Z`);
  const end = new Date(start.getTime() + 7 * 86400_000);
  return { startIso: start.toISOString(), endIso: end.toISOString() };
}

// ── 供给侧：服务质量绩效激励 ──

export interface PerfOrderInput {
  providerId: string;
  gmvYuan: number;
  excluded?: boolean;
}

export interface PerfPayoutLine {
  providerId: string;
  amountYuan: number;
  orderCount: number;
  totalGmvYuan: number;
}

/**
 * 动态分配公式：本单绩效激励 = 全优绩效总余额 ÷ 全站完美单成交额总和 × 该单成交额。
 * 无单人占比上限；首单即参（只有 1 单完美单时拿满全池）。剔除单不计分母、不参与分配。
 */
export function computePerfPayouts(poolYuan: number, orders: PerfOrderInput[]): PerfPayoutLine[] {
  const pool = Math.max(0, r2(Number(poolYuan) || 0));
  const included = orders.filter((o) => !o.excluded && Number(o.gmvYuan) > 0);
  const totalGmv = included.reduce((s, o) => s + Number(o.gmvYuan), 0);
  if (pool <= 0 || totalGmv <= 0) return [];
  const byProvider = new Map<string, PerfPayoutLine>();
  for (const o of included) {
    const gmv = Number(o.gmvYuan);
    const line = byProvider.get(o.providerId) ?? {
      providerId: o.providerId,
      amountYuan: 0,
      orderCount: 0,
      totalGmvYuan: 0,
    };
    line.amountYuan = r2(line.amountYuan + (pool * gmv) / totalGmv);
    line.orderCount += 1;
    line.totalGmvYuan = r2(line.totalGmvYuan + gmv);
    byProvider.set(o.providerId, line);
  }
  return [...byProvider.values()].filter((l) => l.amountYuan > 0);
}

export interface PerfectEligibilityInput {
  fundStatus: string | null | undefined;
  /** 需求方主星（1–5；无评为 null） */
  customerRating: number | null | undefined;
  /** 是否存在已被裁定由服务方担责的争议 */
  sustainedFault: boolean;
  /** 申诉核实服务方无责并保护 */
  appealProtected?: boolean;
}

/** 完美单口径：已结算 ∧（无责申诉保护 ∨ 五星 ∧ 无担责争议）。 */
export function isPerfectEligible(input: PerfectEligibilityInput): boolean {
  if (input.fundStatus !== "SETTLED" && input.fundStatus !== "COMPLETED") return false;
  if (input.appealProtected) return true;
  if (input.sustainedFault) return false;
  return input.customerRating != null && Number(input.customerRating) >= 5;
}

export interface PairHistoryItem {
  customerId: string;
  settledAtMs: number;
}

/**
 * 封闭小圈子异常识别（与真实扣佣摩擦叠加）：近 30 天 ≥5 单已结算，
 * 且对手方 ≤3 个、头部 2 个对手方占 ≥80% → 判定异常闭环，剔除公共绩效（留痕不发放）。
 */
export function detectClosedCircle(history: PairHistoryItem[], nowMs: number): boolean {
  const recent = history.filter(
    (h) => Number.isFinite(h.settledAtMs) && nowMs - h.settledAtMs <= 30 * 86400_000 && nowMs - h.settledAtMs >= -86400_000,
  );
  if (recent.length < 5) return false;
  const counts = new Map<string, number>();
  for (const h of recent) counts.set(h.customerId, (counts.get(h.customerId) ?? 0) + 1);
  if (counts.size > 3) return false;
  const top2 = [...counts.values()].sort((a, b) => b - a).slice(0, 2).reduce((s, n) => s + n, 0);
  return top2 / recent.length >= 0.8;
}

export interface SmallRapidPairInput {
  providerId: string;
  customerId: string;
  gmvYuan: number;
  excluded?: boolean;
}

export interface SmallRapidPairWarning {
  providerId: string;
  customerId: string;
  orderCount: number;
  totalGmvYuan: number;
  avgGmvYuan: number;
  reason: "small_rapid_pair";
}

/**
 * 小额高频同对手刷单基础防线（留痕提示，不拦截发放）：
 * 同一 (provider, customer) 对在一周内有 3~4 单（<5，≥5 单归 detectClosedCircle 闭环口径）、
 * 且每单均为小额（≤¥500）→ 记一条警告随周结结果留痕，供运营复核；不改变既有分配公式。
 */
export function detectSmallRapidPairs(
  orders: SmallRapidPairInput[],
  opts: { minOrders?: number; maxOrdersExclusive?: number; smallOrderMaxYuan?: number } = {},
): SmallRapidPairWarning[] {
  const minOrders = opts.minOrders ?? 3;
  const maxOrdersExclusive = opts.maxOrdersExclusive ?? 5;
  const smallOrderMaxYuan = opts.smallOrderMaxYuan ?? 500;
  const groups = new Map<string, { providerId: string; customerId: string; amounts: number[] }>();
  for (const o of orders) {
    if (o.excluded || !(Number(o.gmvYuan) > 0) || !o.providerId || !o.customerId) continue;
    const key = `${o.providerId}|${o.customerId}`;
    const g = groups.get(key) ?? { providerId: o.providerId, customerId: o.customerId, amounts: [] };
    g.amounts.push(Number(o.gmvYuan));
    groups.set(key, g);
  }
  const warnings: SmallRapidPairWarning[] = [];
  for (const g of groups.values()) {
    if (g.amounts.length < minOrders || g.amounts.length >= maxOrdersExclusive) continue;
    if (!g.amounts.every((a) => a <= smallOrderMaxYuan)) continue;
    const total = r2(g.amounts.reduce((s, a) => s + a, 0));
    warnings.push({
      providerId: g.providerId,
      customerId: g.customerId,
      orderCount: g.amounts.length,
      totalGmvYuan: total,
      avgGmvYuan: r2(total / g.amounts.length),
      reason: "small_rapid_pair",
    });
  }
  return warnings.sort((a, b) =>
    a.providerId === b.providerId ? a.customerId.localeCompare(b.customerId) : a.providerId.localeCompare(b.providerId),
  );
}

// ── 需求侧：72 小时平等助力立减 × 实时水位调节阀 × 暴击 ──

export interface WaterValve {
  /** 余量 < ¥1 暂停 */
  paused: boolean;
  multiplier: number;
  level: "充盈" | "平稳" | "收窄" | "已暂停";
}

/** 实时水位调节阀：充盈放大（1.2×~1.5×）、偏浅收窄拉长普惠周期（0.5×~0.8×）。 */
export function waterValveForBalance(balanceYuan: number): WaterValve {
  const b = Number(balanceYuan) || 0;
  if (b < 1) return { paused: true, multiplier: 0, level: "已暂停" };
  if (b < 10) return { paused: false, multiplier: 0.5, level: "收窄" };
  if (b < 50) return { paused: false, multiplier: 0.65, level: "收窄" };
  if (b < 100) return { paused: false, multiplier: 0.8, level: "收窄" };
  if (b < 500) return { paused: false, multiplier: 1, level: "平稳" };
  if (b < 2000) return { paused: false, multiplier: 1.2, level: "充盈" };
  if (b < 5000) return { paused: false, multiplier: 1.35, level: "充盈" };
  return { paused: false, multiplier: 1.5, level: "充盈" };
}

/** 老友助力衰减：随本周助力次数平滑衰减（下限 15%）；同家庭互助衰减速度减半（计数折半）。 */
export function assistDecayFactor(weekAssistCount: number, sameHousehold: boolean): number {
  const count = Math.max(0, Number(weekAssistCount) || 0);
  const effective = sameHousehold ? count / 2 : count;
  return Math.max(0.15, 1 - 0.18 * effective);
}

export interface BoostAssistInput {
  /** 本单剩余未减额（元） */
  remainingYuan: number;
  /** 全站需求回馈账本实时余额（元） */
  balanceYuan: number;
  /** 助力人是否为新实名亲友（必砍） */
  helperNewRealname?: boolean;
  /** 助力人本周已助力次数 */
  helperWeekAssistCount?: number;
  /** 与受益人是否同家庭 */
  sameHousehold?: boolean;
  /** 受益人此前已结算单数（<3 即新手前 3 单高甜） */
  buyerSettledOrdersBefore?: number;
  /** 暴击掷点 0~1（可注入以便确定性单测；缺省由调用方传 Math.random()） */
  rng01?: number;
}

export interface BoostAssistResult {
  paused: boolean;
  amountYuan: number;
  critKind: "none" | "double" | "free";
  valveMultiplier: number;
  decayFactor: number;
  noviceBoost: boolean;
}

/**
 * 单次砍减 = 剩余未减额 × 基础砍减率 × 水位阀 × 衰减 × 新手加成；
 * ⚡双倍暴击（基础 5%、新手 12% 点击率档）、🎉极稀有全单（0.5%、新手 1%，封顶 ¥4,999）。
 * 新实名亲友必砍（保底 ¥0.01）；余量 <¥1 立即暂停。
 */
export function computeBoostAssist(input: BoostAssistInput): BoostAssistResult {
  const remaining = Math.max(0, r2(Number(input.remainingYuan) || 0));
  const balance = Math.max(0, r2(Number(input.balanceYuan) || 0));
  const valve = waterValveForBalance(balance);
  const decay = assistDecayFactor(input.helperWeekAssistCount ?? 0, input.sameHousehold === true);
  const novice = (Number(input.buyerSettledOrdersBefore) || 0) < 3;
  if (valve.paused || remaining <= 0 || balance <= 0) {
    return { paused: true, amountYuan: 0, critKind: "none", valveMultiplier: 0, decayFactor: decay, noviceBoost: novice };
  }
  const rng = Math.min(0.999999, Math.max(0, Number(input.rng01 ?? 0.5)));
  const freeP = novice ? 0.01 : 0.005;
  const doubleP = novice ? 0.13 : 0.06;
  let critKind: BoostAssistResult["critKind"] = "none";
  let amount: number;
  if (rng < freeP) {
    critKind = "free";
    amount = Math.min(remaining, balance, FEEDBACK_CRIT_FREE_CAP_YUAN);
  } else {
    amount = remaining * BOOST_BASE_RATE * valve.multiplier * decay * (novice ? 1.5 : 1);
    if (rng < doubleP) {
      critKind = "double";
      amount *= 2;
    }
    if (input.helperNewRealname) amount = Math.max(amount, remaining * BOOST_BASE_RATE * valve.multiplier);
    amount = Math.min(amount, remaining, balance);
    if (amount < 0.01) amount = Math.min(0.01, remaining, balance);
  }
  return {
    paused: false,
    amountYuan: r2(amount),
    critKind,
    valveMultiplier: valve.multiplier,
    decayFactor: decay,
    noviceBoost: novice,
  };
}

// ── MIT 超越百分比（严格只读已生效批次快照均值，绝不读实时内部评分）──

/** 同城超越百分比：低于本人批次快照均值的同行占比（样本 <2 回 null 不展示）。 */
export function cityBeatPercentile(myAvgRating: number, peerAvgRatings: number[]): number | null {
  const peers = peerAvgRatings.filter((n) => Number.isFinite(n) && n > 0);
  if (peers.length < 2 || !(Number(myAvgRating) > 0)) return null;
  const below = peers.filter((n) => n < myAvgRating).length;
  return Math.round((below / peers.length) * 100);
}

// ── AI 全自动行情合成（样本不足时城市能级 × 类目时薪常识启发式自动生成）──

export interface SynthesizedMarket {
  p25: number;
  p50: number;
  p75: number;
  n: number;
  marketYuan: number;
  source: "synthesized";
  hourlyMedian: number;
}

/** 城市能级因子：优先显式层级词；否则按城名确定性散列落 0.90~1.20（无逐城手工录表）。 */
export function cityTierFactor(cityTier?: string | null, cityName?: string | null): number {
  const t = String(cityTier ?? "");
  if (/一线|tier.?1/i.test(t)) return 1.3;
  if (/新一线|tier.?1\.5/i.test(t)) return 1.15;
  if (/二线|tier.?2/i.test(t)) return 1.0;
  if (/三线|tier.?3/i.test(t)) return 0.9;
  if (/四线|五线|tier.?[45]/i.test(t)) return 0.85;
  const name = String(cityName ?? "").trim();
  if (name) {
    let h = 0;
    for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
    return 0.9 + (h % 31) / 100;
  }
  return 1;
}

/** 类目常识时薪锚（¥/小时量级启发，仅合成行情兜底用）。 */
export function categoryHourlyAnchor(categoryText?: string | null): number {
  const c = String(categoryText ?? "");
  if (/维修|家电|空调|水电/.test(c)) return 120;
  if (/保洁|家政|清洁|收纳/.test(c)) return 80;
  if (/陪护|照护|月嫂|育婴/.test(c)) return 100;
  if (/按摩|推拿|理疗/.test(c)) return 130;
  if (/跑腿|搬家|配送/.test(c)) return 70;
  return 100;
}

/** 样本不足时的合成参考行情：时薪常识 × 假定 2 小时工时 × 城市能级因子（全自动、零人工录表）。 */
export function synthesizeMarket(opts: {
  categoryText?: string | null;
  cityTier?: string | null;
  cityName?: string | null;
}): SynthesizedMarket {
  const factor = cityTierFactor(opts.cityTier, opts.cityName);
  const hourly = categoryHourlyAnchor(opts.categoryText) * factor;
  const market = Math.round(hourly * 2);
  return {
    p25: Math.round(market * 0.85),
    p50: market,
    p75: Math.round(market * 1.15),
    n: 0,
    marketYuan: market,
    source: "synthesized",
    hourlyMedian: Math.round(hourly),
  };
}

/** 发单草案卡一句话透明避坑比价提示。 */
export function buildMarketHint(
  cal: { p25: number; p50: number; p75: number; marketYuan?: number } | null | undefined,
  budgetYuan?: number | null,
): string | null {
  if (!cal || !(cal.marketYuan ?? cal.p50)) return null;
  const market = Math.round(cal.marketYuan ?? cal.p50);
  if (budgetYuan != null && Number(budgetYuan) > 0) {
    const b = Math.round(Number(budgetYuan));
    if (b >= cal.p75) return `同城行情参考 ¥${market}（区间 ¥${Math.round(cal.p25)}~¥${Math.round(cal.p75)}），本单预算已高于多数成交，成交确定性更高。`;
    if (b < cal.p25) return `同城行情参考 ¥${market}（区间 ¥${Math.round(cal.p25)}~¥${Math.round(cal.p75)}），预算明显低于行情，易流拍——可适当上浮。`;
    return `同城行情参考 ¥${market}（区间 ¥${Math.round(cal.p25)}~¥${Math.round(cal.p75)}），预算在行情区间内。`;
  }
  return `同城行情参考 ¥${market}（区间 ¥${Math.round(cal.p25)}~¥${Math.round(cal.p75)}）。`;
}
