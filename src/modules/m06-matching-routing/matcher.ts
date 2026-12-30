import { getServiceClient } from '@/lib/supabase-client'
import { matchNearby } from '@/modules/m05-geo-index/geo-service'
import { getCategoryConfig } from '@/modules/m03-category-config/category-loader'
import { getCreditScore, getNewbornProtectionFactor, getWeekendMultiplier } from '@/modules/m07-credit/credit-engine'
import { objectiveMultiplier } from '@/base/trust/bayesian-rating'
import { getObjectiveRates } from '@/lib/matching/objective-rate'
import { getBayesianTiers } from '@/lib/matching/bayesian-tier'
import { getCreditTierPrivileges } from '@/lib/credit-privileges'
import { findTemplateConfigByText } from '@/lib/ammo/template-config'
import type { CandidateProvider, ResponseMode } from '@/lib/contracts'

const VALID_RESPONSE_MODES: ResponseMode[] = ['grab_first', 'interest_list', 'agency_dispatch']

export interface Ranker {
  rank(candidates: CandidateProvider[]): Promise<CandidateProvider[]>
}

/**
 * 批11 静态排序公式（修正失真）：信用主项 + 距离显著项 + 历史履约完成率加权。
 * 旧公式 credit*20 - distM/100 让 1 信用分死压 2 公里；新口径约 1 信用分 ≈ 0.2 公里，
 * 5km 内距离差异与信用差异同量级竞争，RPC 半径围栏外的远距离不再靠高分碾压。
 */
export function staticMatchScore(
  adjustedCredit: number,
  tierWeight: number,
  distanceM: number,
  objectiveRate: number | null | undefined,
): number {
  const distKm = Math.max(0, distanceM) / 1000;
  const completionBonus = (objectiveRate ?? 0.5) * 150;
  return adjustedCredit * 5 * tierWeight - distKm * 25 + completionBonus;
}

export class StaticRanker implements Ranker {
  async rank(candidates: CandidateProvider[]): Promise<CandidateProvider[]> {
    return candidates.sort((a, b) => {
      const tierA = getCreditTierPrivileges(a.credit_score)
      const tierB = getCreditTierPrivileges(b.credit_score)
      const scoreA = staticMatchScore(a.credit_score, tierA.matchingWeight, a.distance_m, a.objectiveRate)
      const scoreB = staticMatchScore(b.credit_score, tierB.matchingWeight, b.distance_m, b.objectiveRate)
      return scoreB - scoreA
    })
  }
}

// ── 批11 纯函数：偏好雷达 / 过载 / 连中冷却（导出供单测与发单侧共用口径） ──

export interface ProviderPreference {
  isOnline?: boolean | null;
  /** 批13 心跳：最近活跃时刻（ISO）；null=未迁移/从未心跳（兼容放行，见 isProviderStale） */
  lastSeenAt?: string | null;
  acceptRadiusKm?: number | null;
  minBudgetYuan?: number | null;
  quietHours?: string | null;
  preferredOnly?: boolean | null;
  skills?: string[];
  /** 批19A：规范服务承诺待确认（批次内部治理标记，true 时派单降权 0.5）。 */
  servicePromiseRequired?: boolean | null;
}

export function parseQuietWindow(q: string | null | undefined): { startMin: number; endMin: number } | null {
  const m = String(q ?? "").match(/^(\d{2}):(\d{2})-(\d{2}):(\d{2})$/);
  if (!m) return null;
  const startMin = Number(m[1]) * 60 + Number(m[2]);
  const endMin = Number(m[3]) * 60 + Number(m[4]);
  if (startMin > 1439 || endMin > 1439) return null;
  return { startMin, endMin };
}

/** 是否落在免打扰窗内（本地时间口径；跨夜窗如 23:00-07:00 正确覆盖凌晨）。 */
export function isInQuietWindow(now: Date, quietHours: string | null | undefined): boolean {
  const w = parseQuietWindow(quietHours);
  if (!w) return false;
  const cur = now.getHours() * 60 + now.getMinutes();
  if (w.startMin <= w.endMin) return cur >= w.startMin && cur < w.endMin;
  return cur >= w.startMin || cur < w.endMin;
}

/** 过载降权：在手单越多推得越少（>=5 直接出局，3-4 大幅降权）。返回乘子，0=排除。 */
export function overloadFactor(activeCount: number): number {
  if (!Number.isFinite(activeCount) || activeCount <= 1) return 1;
  if (activeCount === 2) return 0.6;
  if (activeCount <= 4) return 0.35;
  return 0;
}

/** 批13 在线窗口：心跳过期多久视为僵尸在线（分钟，环境变量可调，默认 30）。 */
export function providerHeartbeatWindowMs(envMinutes?: string | null): number {
  const n = Number(envMinutes ?? process.env.PROVIDER_HEARTBEAT_WINDOW_MIN);
  return Number.isFinite(n) && n > 0 ? n * 60_000 : 30 * 60_000;
}

/**
 * 批13 僵尸在线判定：last_seen_at 缺失/不可解析 → 不判过期（存量兼容：未迁移环境全放行）；
 * 有值且超时窗 → 过期（关页未下线者被过滤，活跃师傅心跳续期后正常命中）。
 */
export function isProviderStale(lastSeenAt: string | null | undefined, nowMs: number, windowMs: number): boolean {
  if (!lastSeenAt) return false;
  const t = Date.parse(lastSeenAt);
  if (!Number.isFinite(t)) return false;
  return nowMs - t > windowMs;
}

/** 批19A 规范承诺门乘子：承诺待确认（近 5 笔礼仪/整洁低分 ≥2 次内部降权）时 0.5，确认后恢复 1.0。 */
export function servicePromiseFactor(required: boolean | null | undefined): number {
  return required === true ? 0.5 : 1;
}

/**
 * 新人组合乘数（全站重整第 5 批）：旧口径冷启动 ×0.5 与新人系数叠乘，<3 单净乘数 0.62~0.65
 * 反而惩罚新人。修复：不再施加冷启动半额，组合乘数恒为新人保护系数本身（≥1.0，正向起跑）。
 */
export function newcomerCombinedFactor(completedDeals: number): number {
  return Math.max(1, getNewbornProtectionFactor(completedDeals));
}

export interface DeterministicFactorInput {
  distanceM: number;
  /** 技能与需求类目/标签的命中个数（类目专长匹配）。 */
  skillOverlapCount: number;
  /** 客观履约率 0~1（口碑/绩效维）。 */
  objectiveRate: number | null;
  lastSeenAt?: string | null;
  activeCount: number;
  nowMs: number;
}

/**
 * 0ms 确定性综合因子（替代已切断的串行 semantic-matcher LLM 评分，旧文件待第 6 批扫除）：
 * 距离接近度 + 类目专长 + 履约口碑 + 在线活跃度 + 在手可用性，全部本地同步计算。
 */
export function deterministicMatchFactor(input: DeterministicFactorInput): number {
  const distKm = Math.max(0, Number(input.distanceM) || 0) / 1000;
  const distFactor = distKm <= 2 ? 1.12 : distKm <= 5 ? 1.08 : distKm <= 10 ? 1.04 : distKm <= 20 ? 1.0 : 0.97;
  const overlap = Math.max(0, Math.min(3, Math.floor(Number(input.skillOverlapCount) || 0)));
  const skillFactor = 1 + overlap * 0.04;
  const rate = input.objectiveRate;
  const perfFactor = rate == null || !Number.isFinite(rate) ? 1 : 1 + (Math.max(0, Math.min(1, rate)) - 0.5) * 0.1;
  let activityFactor = 1;
  const seenMs = input.lastSeenAt ? Date.parse(input.lastSeenAt) : NaN;
  if (Number.isFinite(seenMs)) {
    const ageMs = input.nowMs - seenMs;
    activityFactor = ageMs <= 5 * 60_000 ? 1.05 : ageMs <= 30 * 60_000 ? 1.02 : 1;
  }
  const availFactor = input.activeCount <= 0 ? 1.04 : input.activeCount === 1 ? 1.02 : 1;
  return distFactor * skillFactor * perfFactor * activityFactor * availFactor;
}

/** 近期连中冷却：7 天内成交越多乘子越低，与新人保护互补防大户垄断。 */
export function recentWinCoolFactor(recentWins: number): number {
  if (!Number.isFinite(recentWins) || recentWins < 3) return 1;
  if (recentWins < 5) return 0.8;
  return 0.65;
}

/**
 * 偏好雷达过滤：命中任一硬偏好返回拒绝原因（供日志/单测），全过返回 null。
 * demandHaystack 供 preferredOnly 交集判断（类目+标签文本）。
 */
export function preferenceRejectReason(
  prefs: ProviderPreference,
  ctx: { distanceM: number; demandPriceYuan: number | null; now: Date; demandHaystack: string; providerSkills: string[]; blockedPair?: boolean },
): string | null {
  // 批15 拉黑双向屏蔽优先于一切偏好
  if (ctx.blockedPair) return "blocked_pair";
  if (prefs.isOnline === false) return "offline";
  // 批13：开关在线但心跳过期（关页未退）同样视为离线，不再空推
  if (prefs.isOnline && isProviderStale(prefs.lastSeenAt, ctx.now.getTime(), providerHeartbeatWindowMs())) return "offline";
  const radius = prefs.acceptRadiusKm;
  if (typeof radius === "number" && radius > 0 && ctx.distanceM > radius * 1000) return "beyond_radius";
  const minBudget = prefs.minBudgetYuan;
  if (typeof minBudget === "number" && minBudget > 0 && ctx.demandPriceYuan != null && ctx.demandPriceYuan < minBudget) return "below_min_budget";
  if (isInQuietWindow(ctx.now, prefs.quietHours)) return "quiet_hours";
  if (prefs.preferredOnly) {
    const hay = ctx.demandHaystack.toLowerCase();
    const hit = (prefs.skills ?? ctx.providerSkills).some(
      (s) => s && (hay.includes(s.toLowerCase()) || s.toLowerCase().includes(hay.trim().toLowerCase())),
    );
    if (!hit) return "not_preferred_category";
  }
  return null;
}

let currentRanker: Ranker = new StaticRanker()

export function setRanker(ranker: Ranker): void {
  currentRanker = ranker
}

export function resetRanker(): void {
  currentRanker = new StaticRanker()
}

interface MatchInput {
  protocolId: string
  latitude: number
  longitude: number
  category: string
  requiredSkills?: string[]
}

export interface MatchedCandidateInfo {
  providerId: string
  distanceM: number
  skills: string[]
  creditScore: number
}

interface MatchResult {
  candidateIds: string[]
  /** 批11：排序后全量候选（含距离/技能），供发单侧分波次推送与匹配理由文案。 */
  candidates: MatchedCandidateInfo[]
  responseMode: ResponseMode
  matchedCount: number
}

type CategoryConfigRow = NonNullable<Awaited<ReturnType<typeof getCategoryConfig>>>

/** 批11 长尾回落：类目未注册 category_configs 时不再抛错哑火——
 *  先读 ammo_templates 标准类目合成默认配置（grab_first/低门槛），仍无模板用通用默认档。 */
async function resolveConfigWithFallback(category: string): Promise<{ config: CategoryConfigRow; templateCategory: string | null }> {
  const svc = getServiceClient()
  const existing = await getCategoryConfig(category)
  if (existing) {
    if (!VALID_RESPONSE_MODES.includes(existing.response_mode)) {
      console.warn(`[M06] Invalid response_mode "${existing.response_mode}" for category "${category}", falling back to grab_first`)
      return { config: { ...existing, response_mode: "grab_first" as ResponseMode }, templateCategory: null }
    }
    return { config: existing, templateCategory: null }
  }
  let templateCategory: string | null = null
  let riskTier: CategoryConfigRow["risk_tier"] = "low"
  try {
    const tpl = await findTemplateConfigByText(svc, category)
    if (tpl?.category) {
      templateCategory = tpl.category
      riskTier = tpl.valueType === "experiential" ? "medium" : "low"
    }
  } catch {
    /* 模板读取失败走通用默认档（#10 降级不拦推） */
  }
  console.warn(`[M06] Category "${category}" not in category_configs; falling back to ammo/default config (template=${templateCategory ?? "none"})`)
  return {
    config: {
      id: "default-fallback",
      category: templateCategory ?? category,
      risk_tier: riskTier,
      schema_json: {},
      entry_requirements: null,
      response_mode: "grab_first",
      safety_requirements: null,
      enabled: true,
      version: 0,
    },
    templateCategory,
  }
}

export async function routeProtocol(input: MatchInput): Promise<MatchResult> {
  const { config: safeConfig, templateCategory } = await resolveConfigWithFallback(input.category)
  const responseMode = safeConfig.response_mode as ResponseMode

  // 需求侧类目与供给池标准类目多查（别名类目如「同城跑腿」与模板类目可能不一致；
  // 标准类目「家政」命中既有配置时也须桥接到模板类目「家政保洁」——供给池行按模板类目落库）
  const catSet = new Set<string>([input.category, templateCategory].filter((c): c is string => !!c))
  try {
    const svcCats = getServiceClient()
    const tplInput = await findTemplateConfigByText(svcCats, input.category)
    if (tplInput?.category) catSet.add(tplInput.category)
    const { resolveDbCategory } = await import('@/lib/demand/classifier')
    const dbCat = resolveDbCategory(input.category)
    if (dbCat) {
      catSet.add(dbCat)
      const tplDb = await findTemplateConfigByText(svcCats, dbCat)
      if (tplDb?.category) catSet.add(tplDb.category)
    }
  } catch {
    /* 类目桥接失败按原类目单查（#10） */
  }
  const categoriesToTry = [...catSet]
  // 全站重整第 5 批扩圈修复：以「过滤后有效合格人数」决定是否扩圈（旧口径地理池非空即停，
  // 首圈过滤清空永不重试 10/20km）；末级全城兜底（超大半径 = 有坐标者按距离序全量）。
  const ALL_CITY_RADIUS_KM = 10_000
  for (const radiusKm of [5, 10, 20, ALL_CITY_RADIUS_KM]) {
    const byProvider = new Map<string, Awaited<ReturnType<typeof matchNearby>>[number]>()
    for (const cat of categoriesToTry) {
      const rows = await matchNearby({
        lat: input.latitude,
        lng: input.longitude,
        radiusKm,
        category: cat,
        requiredSkills: input.requiredSkills,
      })
      for (const r of rows) {
        const prev = byProvider.get(r.provider_id)
        if (!prev || r.distance_m < prev.distance_m) byProvider.set(r.provider_id, r)
      }
    }
    const geoCandidates = [...byProvider.values()]
    if (geoCandidates.length === 0) continue
    const result = await processCandidates(geoCandidates, input.protocolId, responseMode, safeConfig, input.category)
    if (result.candidateIds.length > 0) return result
  }

  await logEmptyPool(input.protocolId, input.category)
  return { candidateIds: [], candidates: [], responseMode, matchedCount: 0 }
}

async function processCandidates(
  geoResults: Awaited<ReturnType<typeof matchNearby>>,
  protocolId: string,
  responseMode: ResponseMode,
  config: NonNullable<Awaited<ReturnType<typeof getCategoryConfig>>>,
  category?: string,
): Promise<MatchResult> {
  const entryReqs = config.entry_requirements as Record<string, unknown> | null
  const minCredit = entryReqs?.manual_review ? 70 : 50

  const providerIds = geoResults.map((g) => g.provider_id)

  const creditResults = await batchLoadCreditScores(providerIds)
  const creditMap = new Map(creditResults.map((c) => [c.userId, c]))

  const { data: walletData } = await getServiceClient()
    .from('provider_wallets')
    .select('provider_id, deposit_amount, is_staked')
    .in('provider_id', providerIds)
  const depositMap = new Map((walletData ?? []).map((w) => [w.provider_id, { depositAmount: Number(w.deposit_amount ?? 0), isStaked: !!w.is_staked }]))

  // R7 客观率加权（用户裁决 2026-09-18，A 温和口径）：批量派生一次，
  // 失败回空 Map→乘子 1.0（宪法 #10，不拦派单）。
  const objectiveMap = await getObjectiveRates(providerIds)

  // B 贝叶斯定档上线（用户裁决 2026-09-18）：批量定档一次，失败回空 Map→全放行（#10）。
  const tierMap = await getBayesianTiers(providerIds, { category: config.category })

  // 批11 接单雷达偏好批量加载（profiles 增列；未迁移/查询失败回空 Map→不拦截 #10）。
  const prefsMap = new Map<string, ProviderPreference>()
  try {
    const { data: prefRows } = await getServiceClient()
      .from("profiles")
      .select("id, is_online, last_seen_at, accept_radius_km, min_budget_yuan, quiet_hours, preferred_only, skills, service_promise_required")
      .in("id", providerIds)
    for (const r of ((prefRows ?? []) as Array<Record<string, unknown>>)) {
      const skillsRaw = r.skills;
      prefsMap.set(String(r.id), {
        isOnline: typeof r.is_online === "boolean" ? r.is_online : null,
        lastSeenAt: typeof r.last_seen_at === "string" ? r.last_seen_at : null,
        acceptRadiusKm: typeof r.accept_radius_km === "number" ? r.accept_radius_km : null,
        minBudgetYuan: typeof r.min_budget_yuan === "number" ? r.min_budget_yuan : null,
        quietHours: typeof r.quiet_hours === "string" ? r.quiet_hours : null,
        preferredOnly: typeof r.preferred_only === "boolean" ? r.preferred_only : null,
        servicePromiseRequired: typeof r.service_promise_required === "boolean" ? r.service_promise_required : null,
        skills: Array.isArray(skillsRaw) ? (skillsRaw as string[]) : typeof skillsRaw === "string" ? [skillsRaw] : [],
      })
    }
  } catch {
    /* 偏好列缺席时全放行 */
  }

  // 批11 在手单量 + 近期连中批量计数（失败回全 0 → 乘子 1.0 不拦派 #10）。
  const activeCountMap = new Map<string, number>()
  const recentWinMap = new Map<string, number>()
  try {
    const svcActive = getServiceClient()
    const seenContracts = new Set<string>()
    const [{ data: fundRows }, { data: stageRows }] = await Promise.all([
      svcActive.from("contracts").select("id, provider_id").in("provider_id", providerIds)
        .in("fund_status", ["PENDING_HELD", "HELD", "SATISFACTION_HELD"]).limit(1000),
      svcActive.from("contracts").select("id, provider_id").in("provider_id", providerIds)
        .in("service_stage", [1, 2, 3, 4]).limit(1000),
    ])
    for (const r of [...((fundRows ?? []) as Array<{ id: string; provider_id: string }>), ...((stageRows ?? []) as Array<{ id: string; provider_id: string }>)]) {
      if (seenContracts.has(r.id)) continue
      seenContracts.add(r.id)
      activeCountMap.set(r.provider_id, (activeCountMap.get(r.provider_id) ?? 0) + 1)
    }
    const sinceIso = new Date(Date.now() - 7 * 24 * 3600_000).toISOString()
    const { data: recentRows } = await svcActive.from("contracts")
      .select("provider_id").in("provider_id", providerIds)
      .gte("completed_at", sinceIso).limit(1000)
    for (const r of ((recentRows ?? []) as Array<{ provider_id: string }>)) {
      recentWinMap.set(r.provider_id, (recentWinMap.get(r.provider_id) ?? 0) + 1)
    }
  } catch {
    /* 计数链缺席不拦派单 */
  }

  // P5a 定制过滤（用户裁决 2026-09-18）：有活跃定制项的单只派给开关打开的师傅；
  // 开关表缺席/查询失败→放行（#10，不拦派单）。
  let needsCustom = false
  const customOk = new Set<string>()
  // 批11 需求上下文：价格（偏好最低预算过滤）与海stack（专长交集判断）
  let demandPriceYuan: number | null = null
  // 批15 拉黑配对集（我拉黑的 + 拉黑我的），推前硬过滤
  let blockedPairIds = new Set<string>()
  let demandHaystack = `${config.category} ${category ?? ""}`
  try {
    const { data: linked } = await getServiceClient()
      .from("demands")
      .select("id, price, budget, title, demander_id")
      .eq("protocol_id", protocolId)
      .limit(1)
    const linkedRow = ((linked ?? []) as { id: string; price?: number | null; budget?: number | null; title?: string | null }[])[0]
    const demandId = linkedRow?.id
    // 批15：加载与发单人互拉黑的候选集（拉黑任一方向即不推）
    try {
      const { loadBlockedPairIds } = await import("@/lib/safety/blocks")
      const demanderIdForBlocks = (linkedRow as { demander_id?: string | null } | undefined)?.demander_id
      if (demanderIdForBlocks) {
        blockedPairIds = await loadBlockedPairIds(getServiceClient(), String(demanderIdForBlocks), providerIds)
      }
    } catch {
      /* 拉黑表缺席不拦派单 */
    }
    const price = linkedRow?.price ?? linkedRow?.budget ?? null
    demandPriceYuan = typeof price === "number" && Number.isFinite(price) ? price : null
    demandHaystack = `${demandHaystack} ${linkedRow?.title ?? ""}`
    const { data: protoCtx } = await getServiceClient()
      .from("protocols").select("category_fields").eq("id", protocolId).maybeSingle()
    const biz = ((protoCtx as { category_fields?: Record<string, unknown> } | null)?.category_fields?.bizParams ?? {}) as Record<string, unknown>
    const tagList = Array.isArray(biz.tags) ? (biz.tags as unknown[]).map(String).join(" ") : ""
    demandHaystack = `${demandHaystack} ${tagList}`
    if (demandId) {
      const { data: items } = await getServiceClient()
        .from("demand_customizations")
        .select("id")
        .eq("demand_id", demandId)
        .eq("status", "active")
        .limit(1)
      needsCustom = ((items ?? []).length ?? 0) > 0
    }
    if (needsCustom) {
      const { data: profs } = await getServiceClient()
        .from("profiles")
        .select("id, accepts_custom")
        .in("id", providerIds)
      for (const p of ((profs ?? []) as { id: string; accepts_custom: boolean | null }[])) {
        if (p.accepts_custom !== false) customOk.add(p.id)
      }
    }
  } catch {
    needsCustom = false
  }

  const candidateRecords: CandidateProvider[] = []

  // 批11 共用算分助手 → 第 5 批确定性化：新人保护(≥1.0)→周末→质押→客观率→过载降权→连中冷却；
  // 语义串行 LLM 已切断，替换为 0ms 确定性综合因子（专长/距离/口碑/活跃/可用）。
  // 偏好雷达在此统一过滤（主池/降级池同口径）；overloadFactor=0 直接排除。
  const buildScore = (
    geo: Awaited<ReturnType<typeof matchNearby>>[number],
    credit: { baseScore: number; baseTotalDeals: number },
  ): { cs: number; objRate: number | null } | null => {
    const prefs = prefsMap.get(geo.provider_id)
    if (prefs && preferenceRejectReason(prefs, {
      distanceM: geo.distance_m,
      demandPriceYuan,
      now: new Date(),
      demandHaystack,
      providerSkills: geo.skills ?? [],
      blockedPair: blockedPairIds.has(geo.provider_id),
    })) return null
    const activeCount = activeCountMap.get(geo.provider_id) ?? 0
    const of = overloadFactor(activeCount)
    if (of <= 0) return null
    let cs = credit.baseScore
    const newcomerFactor = newcomerCombinedFactor(credit.baseTotalDeals)
    const weekendMul = getWeekendMultiplier()
    const coolFactor = recentWinCoolFactor(recentWinMap.get(geo.provider_id) ?? 0)
    // 批19A：规范承诺待确认 → 内部降权（不禁单），确认完成即恢复
    const promiseFactor = servicePromiseFactor(prefs?.servicePromiseRequired)
    cs = Math.round(cs * newcomerFactor * weekendMul * coolFactor * promiseFactor * 100) / 100
    const objRate = objectiveMap.get(geo.provider_id)?.rate ?? null
    const hayLower = demandHaystack.toLowerCase()
    const skillOverlap = (geo.skills ?? []).filter((s) => s && hayLower.includes(s.toLowerCase())).length
    const detFactor = deterministicMatchFactor({
      distanceM: geo.distance_m,
      skillOverlapCount: skillOverlap,
      objectiveRate: objRate,
      lastSeenAt: prefs?.lastSeenAt ?? null,
      activeCount,
      nowMs: Date.now(),
    })
    cs = Math.round(cs * detFactor * 100) / 100
    const dep = depositMap.get(geo.provider_id)
    const depositMultiplier = dep?.isStaked && dep.depositAmount >= 500 ? 1.2 : 1.0
    cs = Math.round(cs * depositMultiplier * 100) / 100
    cs = Math.round(cs * objectiveMultiplier(objRate) * of * 100) / 100
    return { cs, objRate }
  }

  for (const geo of geoResults) {
    const credit = creditMap.get(geo.provider_id)
    if (!credit || credit.baseScore < minCredit) continue

    // B：贝叶斯最差档（tier 1）硬排除；null/缺席＝样本不足，放行（新人保护对齐）。
    if (tierMap.get(geo.provider_id)?.tier === 1) continue

    // P5a：定制单只派给开关打开的师傅（批量档案缺席＝无信用档案，本就不可派）。
    if (needsCustom && !customOk.has(geo.provider_id)) continue

    if (entryReqs?.qualification) {
      const quals = entryReqs.qualification as string[]
      const hasQuals = await checkQualifications(geo.provider_id, config.category, quals)
      if (!hasQuals) continue
    }

    const built = buildScore(geo, credit)
    if (!built) continue

    candidateRecords.push({
      provider_id: geo.provider_id,
      distance_m: geo.distance_m,
      credit_score: built.cs,
      category_score: credit.categoryScore ?? 0,
      skills: geo.skills,
      objectiveRate: built.objRate,
    })
  }

  if (candidateRecords.length === 0) {
    for (const geo of geoResults) {
      const credit = creditMap.get(geo.provider_id)
      if (credit && credit.baseScore >= 30) {
        // P5a：降级池同样执行定制开关过滤。
        if (needsCustom && !customOk.has(geo.provider_id)) continue
        // B：降级池同样执行 tier 1 硬排除（最差档永不放单）。
        if (tierMap.get(geo.provider_id)?.tier === 1) continue
        // 第 5 批：降级池同样严守高风险资质门，绝不借降级被强推。
        if (entryReqs?.qualification) {
          const quals = entryReqs.qualification as string[]
          const hasQuals = await checkQualifications(geo.provider_id, config.category, quals)
          if (!hasQuals) continue
        }
        const built = buildScore(geo, credit)
        if (!built) continue
        candidateRecords.push({
          provider_id: geo.provider_id,
          distance_m: geo.distance_m,
          credit_score: built.cs,
          category_score: credit.categoryScore ?? 0,
          skills: geo.skills,
          objectiveRate: built.objRate,
        })
      }
    }
  }

  // 批11 运维可观测：地理池与过滤后池计数（定位空池是地理缺席还是过滤清空）
  console.log(`[M06] pool protocol=${protocolId} category=${config.category} geo=${geoResults.length} kept=${candidateRecords.length}`)

  if (candidateRecords.length === 0) {
    // 空池不就地记日志：由 routeProtocol 扩圈耗尽后统一 logEmptyPool（防每圈重复建管理员任务）
    return { candidateIds: [], candidates: [], responseMode, matchedCount: 0 }
  }

  const rankerToUse = await maybeActivateBandit(category ?? config.category, candidateRecords)
  const ranked = await rankerToUse.rank(candidateRecords)
  const topCandidates = ranked.slice(0, 10)

  const { data: tipProtocol } = await getServiceClient()
    .from('protocols')
    .select('core_fields')
    .eq('id', protocolId)
    .single()
  const hasTip = (tipProtocol?.core_fields as Record<string, unknown> ?? {}).has_tip === true
  const tipMultiplier = hasTip ? 1.5 : 1.0

  const boostedCandidates = topCandidates.map((c) => ({
    ...c,
    credit_score: Math.round(c.credit_score * tipMultiplier * 100) / 100,
  }))
  // 批11：tip 后按新静态公式重排（保距离/履约权重，不回退纯信用序）
  boostedCandidates.sort((a, b) => {
    const wa = getCreditTierPrivileges(a.credit_score).matchingWeight
    const wb = getCreditTierPrivileges(b.credit_score).matchingWeight
    return staticMatchScore(b.credit_score, wb, b.distance_m, b.objectiveRate)
      - staticMatchScore(a.credit_score, wa, a.distance_m, a.objectiveRate)
  })

  await getServiceClient()
    .from('protocols')
    .update({ status: 'matching' })
    .eq('id', protocolId)

  return {
    candidateIds: boostedCandidates.map((c) => c.provider_id),
    candidates: boostedCandidates.map((c) => ({
      providerId: c.provider_id,
      distanceM: c.distance_m,
      skills: c.skills ?? [],
      creditScore: c.credit_score,
    })),
    responseMode,
    matchedCount: boostedCandidates.length,
  }
}

async function batchLoadCreditScores(userIds: string[]): Promise<Array<{ userId: string; baseScore: number; categoryScore: number | null; baseTotalDeals: number }>> {
  const results = await Promise.all(userIds.map((uid) => getCreditScore(uid)))
  return userIds.map((userId, i) => ({
    userId,
    baseScore: results[i].baseScore,
    categoryScore: results[i].categoryScore,
    baseTotalDeals: results[i].baseTotalDeals,
  }))
}

async function checkQualifications(
  userId: string,
  category: string,
  requiredQuals: string[],
): Promise<boolean> {
  const { data } = await getServiceClient()
    .from('provider_qualifications')
    .select('qualification_type, verified')
    .eq('user_id', userId)
    .eq('category', category)

  if (!data || data.length === 0) return false

  const verifiedQuals = data
    .filter((q) => q.verified)
    .map((q) => q.qualification_type)

  return requiredQuals.every((rq) => verifiedQuals.includes(rq))
}

const MONTHLY_ORDER_THRESHOLD = 30

async function maybeActivateBandit(category: string, candidates: CandidateProvider[]): Promise<Ranker> {
  if (currentRanker instanceof StaticRanker === false) return currentRanker

  for (const c of candidates) {
    const { data } = await getServiceClient()
      .from('credit_records')
      .select('base_total_deals')
      .eq('user_id', c.provider_id)
      .maybeSingle()

    const deals = (data?.base_total_deals as number) ?? 0
    if (deals >= MONTHLY_ORDER_THRESHOLD) {
      const { BanditRanker, epsilonFor } = await import('@/modules/m08-bandit/bandit-ranker')
      const bandit = new BanditRanker(epsilonFor())
      setRanker(bandit)
      console.log(`[M06] Bandit ranker auto-activated: provider ${c.provider_id} has ${deals} deals`)
      return bandit
    }
  }

  return currentRanker
}

async function logEmptyPool(protocolId: string, category: string): Promise<void> {
  await getServiceClient().from('evidence_log').insert({
    protocol_id: protocolId,
    event_type: 'match_empty',
    payload: { category, reason: 'No candidates found after all escalation steps' },
  })
  await getServiceClient().from('admin_tasks').insert({
    protocol_id: protocolId,
    type: 'manual_assignment',
    payload: { category, reason: 'Empty candidate pool after 20km expansion' },
  })
  console.warn(`[M06] Empty candidate pool for protocol ${protocolId} (${category}) — admin_task created`)
}
