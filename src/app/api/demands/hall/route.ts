import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { extractDomainFocus } from "@/lib/demand/domain-focus";
import { maskPublicArea, scrubSensitiveText } from "@/lib/demand/public-area";
import { distanceKm, geoFromName } from "@/base/geo/geo";
import { isPrivacySensitiveText } from "@/base/safe/content-compliance";
import { BOOKED_ACTIVE_STATUSES } from "@/lib/demand/booking";
import { getConfig } from "@/lib/platform/config";
import { resolvePiiPlaintext } from "@/base/safe/pii-crypto";
import { ensurePiiKeyConfigured } from "@/lib/pii-key";
import { computeCommission, type CommissionPolicy, type CommissionValueType } from "@/base/pricing/commission";
import { resolveCommissionPolicy } from "@/lib/pricing/commission-resolve";
import { isTargetProtected } from "@/lib/demand/targeted";
import { evaluateEnroute, type EnrouteWindow } from "@/lib/demand/enroute";
import { jitterPoint } from "@/lib/demand/geo-jitter";
import { deriveDemandWindow } from "@/base/dispatch/timeslot-conflict";
import { hasVerifiedCertification } from "@/base/dispatch/cert-gate";
import { getMaskedHouseholdTaboosMap } from "@/lib/household/service";
import { loadBlockedPairIds } from "@/lib/safety/blocks";

/**
 * 模块2 服务方大厅数据面：GET /api/demands/hall
 * 隐私铁律：接单前只下发脱敏商圈 + 擦洗后文本；精确门牌（bizParams.exactAddress）永不进入本接口，
 * 只有建约后合同链路（protocols RLS 当事方）可见。距离按服务方坐标与单方坐标真算（纯线上单不限距）。
 * 附带 viewerGate 事前防呆信号（本人实名/高敏门禁/已接时段），卡面据此预亮需求而非点完报错。
 */
export interface HallDemandOut {
  id: string;
  title: string;
  description: string | null;
  status: string;
  price: number | null;
  budget: number | null;
  demander_id: string | null;
  timeslot_start: string | null;
  /** 第 5 批：统一时窗推导三字段（显式双端/startsAt/时长），供前端预亮同口径判定。 */
  timeslot_end?: string | null;
  startsAt?: string | null;
  durationMinutes?: number | null;
  created_at: string;
  /** 脱敏商圈（永不含精确门牌）。 */
  area: string | null;
  focus: ReturnType<typeof extractDomainFocus>;
  allowProviderQuote: boolean;
  quoteMode: "A1" | "A2" | "B";
  onlineOnly: boolean;
  /** 真实公里数（无坐标/纯线上为 null）。 */
  distanceKm: number | null;
  /** 地图点位（真坐标微偏移脱敏后；无坐标时为商圈伪点）。 */
  publicLat: number;
  publicLng: number;
  riskHigh: boolean;
  matchLabel: string | null;
  commissionRate: number;
  /** 批11 三维抽佣试算（按本单价现算，与结算快照同源函数）。 */
  commissionYuan?: number;
  valueType?: CommissionValueType;
  commissionOverrideRate?: number | null;
  /** 批12 定向邀约：本单正指向我（且在保护期内）。 */
  isTargetedForMe?: boolean;
  targetProtected?: boolean;
  /** 批20 家庭归因与严选固定标记（组装对象既有字段，接口同步声明）。 */
  accountGroupId?: string | null;
  isHouseholdFixedForMe?: boolean;
  /** 第1B刀：当前用户是否在首波派单名单且波次未过（仅布尔面，零候选 ID 泄漏）。 */
  isWave1Candidate?: boolean;
  /** 第1B刀：当前用户是否已对本单首波拒单。 */
  hasDeclinedWave1?: boolean;
  /** 第2A刀：该单所属家庭的脱敏共享禁忌（无家庭/无禁忌为空数组，不泄 PII）。 */
  householdTaboos?: string[];
  /** 批19B 顺路好单：距在手订单 ≤3.5km 且时段衔接缓冲 ≥30 分钟（冲突绝不标）。 */
  enroute?: { distanceKm: number; bufferMinutes: number; label: string } | null;
  demander: {
    id: string;
    displayName: string;
    avatarPreset: string;
    creditScore: number;
    verified: boolean;
  } | null;
}

export interface ViewerGate {
  verified: boolean;
  skillsGate: string | null;
  highRiskNoCert: boolean;
  hasLocation: boolean;
  bookedSlots: Array<{ start: string | null; end: string | null }>;
}

const CHENGDU = { lat: 30.5728, lng: 104.0668 };

function skillsOverlap(viewerSkills: unknown, haystack: string): boolean {
  const list: string[] = Array.isArray(viewerSkills)
    ? viewerSkills.map(String)
    : typeof viewerSkills === "string" && viewerSkills
      ? (() => { try { const v = JSON.parse(viewerSkills); return Array.isArray(v) ? v.map(String) : [viewerSkills]; } catch { return viewerSkills.split(/[,，]/); } })()
      : [];
  const h = haystack.toLowerCase();
  return list.some((s) => s.trim().length >= 2 && h.includes(s.trim().toLowerCase()));
}

/** 波次 jsonb 名单解析（数组直读 / 字符串 JSON 兜底），仅服务端判定用、不下发。 */
function asWaveIdList(v: unknown): string[] {
  if (Array.isArray(v)) return v.map(String);
  if (typeof v === "string" && v) {
    try {
      const parsed = JSON.parse(v) as unknown;
      return Array.isArray(parsed) ? parsed.map(String) : [];
    } catch { return []; }
  }
  return [];
}

export const GET = withAuth(async (_req, user) => {
  const svc = getServiceClient();

  type ActiveOrderRow = {
    id: unknown; latitude: unknown; longitude: unknown; timeslot_start: unknown; timeslot_end: unknown; protocol_id: unknown;
  };

  // 第 5 批并行化（批1）：互不依赖查询 Promise.all 并行——本人档案/已接时段/大厅单/严选标记/在手单/配置模板。
  // 每路保留既有 try 降级语义（单路失败不拖垮大厅，与旧串行瀑布逐项等价）。
  const loadBooked = async (): Promise<Array<Record<string, unknown>>> => {
    try {
      const { data: booked } = await svc
        .from("demands")
        .select("timeslot_start, timeslot_end, protocol_id")
        .eq("matched_provider_id", user.id)
        .in("status", [...BOOKED_ACTIVE_STATUSES]);
      return (booked ?? []) as Array<Record<string, unknown>>;
    } catch {
      return [];
    }
  };
  const loadFixed = async (): Promise<Set<string>> => {
    const ids = new Set<string>();
    try {
      const { data: fixedRows } = await svc
        .from("household_fixed_providers")
        .select("group_id")
        .eq("provider_id", user.id);
      for (const r of (fixedRows ?? []) as Array<{ group_id?: string }>) {
        if (r.group_id) ids.add(String(r.group_id));
      }
    } catch { /* 家庭表缺席无置顶 */ }
    return ids;
  };
  const loadActiveOrders = async (): Promise<ActiveOrderRow[]> => {
    try {
      const { data: act } = await svc
        .from("demands")
        .select("id, latitude, longitude, timeslot_start, timeslot_end, protocol_id")
        .eq("matched_provider_id", user.id)
        .in("status", [...BOOKED_ACTIVE_STATUSES])
        .limit(20);
      let orders = (act ?? []) as ActiveOrderRow[];
      const seen = new Set(orders.map((a) => String(a.id)));
      const { data: heldCtr } = await svc
        .from("contracts")
        .select("demand_id")
        .eq("provider_id", user.id)
        .eq("fund_status", "HELD")
        .limit(20);
      const heldDemandIds = ((heldCtr ?? []) as Array<{ demand_id: string | null }>).map((r) => r.demand_id).filter(Boolean) as string[];
      const missing = heldDemandIds.filter((id) => !seen.has(id));
      if (missing.length > 0) {
        const { data: extra } = await svc
          .from("demands")
          .select("id, latitude, longitude, timeslot_start, timeslot_end, protocol_id")
          .in("id", missing)
          .limit(20);
        orders = [...orders, ...((extra ?? []) as ActiveOrderRow[])];
      }
      return orders;
    } catch {
      return [];
    }
  };
  const loadConfig = async () => {
    let cfgCommissionRate = 0;
    let commissionPolicy: CommissionPolicy | null = null;
    const templateCommissionByCategory = new Map<string, number>();
    const templateValueTypeByCategory = new Map<string, CommissionValueType>();
    try {
      const cfg = await getConfig();
      const cr = Number(cfg?.fees?.commissionRate);
      if (Number.isFinite(cr) && cr >= 0 && cr <= 1) cfgCommissionRate = cr;
      commissionPolicy = await resolveCommissionPolicy();
      const { data: tpls } = await svc
        .from("ammo_templates")
        .select("category, pricing_config, value_type")
        .eq("enabled", true)
        .limit(300);
      for (const r of (tpls ?? []) as Array<{ category?: string; pricing_config?: { commissionRateOverride?: unknown }; value_type?: string }>) {
        const ov = Number(r.pricing_config?.commissionRateOverride);
        if (r.category && Number.isFinite(ov) && ov >= 0 && ov <= 1) {
          templateCommissionByCategory.set(String(r.category), ov);
        }
        if (r.category && (r.value_type === "experiential" || r.value_type === "hybrid" || r.value_type === "functional")) {
          templateValueTypeByCategory.set(String(r.category), r.value_type);
        }
      }
    } catch {
      /* 配置读取失败回落 0（与结算 fail-safe 同口径） */
    }
    return { cfgCommissionRate, commissionPolicy, templateCommissionByCategory, templateValueTypeByCategory };
  };

  const [viewerProfRes, bookedRows, demandsRes, myFixedGroupIds, activeOrders, configData] = await Promise.all([
    svc
      .from("profiles")
      .select("latitude, longitude, verification_status, skills_gate, skills_risk_tier, verification_certificates, skills")
      .eq("id", user.id)
      .maybeSingle(),
    loadBooked(),
    svc
      .from("demands")
      .select("id, title, description, status, price, budget, demander_id, protocol_id, timeslot_start, timeslot_end, created_at, latitude, longitude, target_provider_id, topology_mode, provider_slots, matched_provider_id, account_group_id")
      .in("status", ["OPEN", "BOOKED", "ASSIGNED"])
      .not("title", "ilike", "%调试%")
      .not("title", "ilike", "%E2E%")
      .not("title", "ilike", "%冒烟%")
      .order("created_at", { ascending: false })
      .limit(50),
    loadFixed(),
    loadActiveOrders(),
    loadConfig(),
  ]);
  const { cfgCommissionRate, commissionPolicy, templateCommissionByCategory, templateValueTypeByCategory } = configData;

  const vp = (viewerProfRes?.data ?? {}) as {
    latitude?: number | null; longitude?: number | null;
    verification_status?: string | null; skills_gate?: string | null;
    skills_risk_tier?: string | null; verification_certificates?: unknown; skills?: unknown;
  };
  const viewerPoint =
    typeof vp.latitude === "number" && typeof vp.longitude === "number"
      ? { lat: vp.latitude, lng: vp.longitude }
      : null;
  // 第 5 批收严高敏预亮（仅已审证照过门，与 assign/quotes 同一纯判定）
  const viewerGate: ViewerGate = {
    verified: vp.verification_status === "approved",
    skillsGate: vp.skills_gate ?? null,
    highRiskNoCert: vp.skills_risk_tier === "high" && !hasVerifiedCertification(vp.verification_certificates),
    hasLocation: !!viewerPoint,
    bookedSlots: [],
  };

  const { data: rows, error } = demandsRes;
  if (error) {
    return NextResponse.json({ error: "大厅加载失败，请稍后再试" }, { status: 500 });
  }
  const allDemands = (rows ?? []) as Array<Record<string, unknown>>;

  type ProtoInfo = {
    focus: ReturnType<typeof extractDomainFocus>;
    publicArea: string | null;
    onlineOnly: boolean;
    quoteMode: "A1" | "A2" | "B";
    riskHigh: boolean;
    lat: number | null;
    lng: number | null;
    category: string;
    commissionRate: number;
    valueType?: CommissionValueType;
    commissionOverrideRate?: number | null;
    startsAt: string | null;
    durationMinutes: number | null;
  };

  // 第 5 批并行化（批2）：席位计数/协议信息/需求方名片互不依赖，并行加载。
  const demandIdsForSeats = allDemands
    .filter((d) => d.topology_mode === "one_to_many" && d.status === "ASSIGNED")
    .map((d) => String(d.id));
  const loadSeatCounts = async (): Promise<Map<string, number>> => {
    let counts = new Map<string, number>();
    if (demandIdsForSeats.length > 0) {
      try {
        const { data: seatRows, error: seatError } = await svc
          .from("contract_participants")
          .select("demand_id, user_id")
          .in("demand_id", demandIdsForSeats)
          .eq("role", "provider");
        if (!seatError) {
          const byDemand = new Map<string, Set<string>>();
          for (const row of (seatRows ?? []) as Array<{ demand_id: unknown; user_id: unknown }>) {
            const did = String(row.demand_id ?? "");
            if (!did) continue;
            const set = byDemand.get(did) ?? new Set<string>();
            if (row.user_id) set.add(String(row.user_id));
            byDemand.set(did, set);
          }
          counts = new Map([...byDemand].map(([id, set]) => [id, set.size]));
        }
      } catch { /* 席位计数失败保守回退（assign 终校验） */ }
    }
    return counts;
  };
  const pids = [
    ...new Set([
      ...allDemands.map((d) => d.protocol_id),
      ...activeOrders.map((a) => a.protocol_id),
    ].filter(Boolean)),
  ] as string[];
  const loadProtos = async (): Promise<Map<string, ProtoInfo>> => {
    const map = new Map<string, ProtoInfo>();
    if (pids.length === 0) return map;
    try {
      const { data: protos } = await svc.from("protocols").select("id, category_fields, risk_tier, category").in("id", pids);
      for (const p of (protos ?? []) as Array<Record<string, unknown>>) {
        const cf = (p.category_fields ?? {}) as Record<string, unknown>;
        const bp = ((cf.bizParams ?? {}) as Record<string, unknown>) ?? {};
        const focus = extractDomainFocus(cf);
        const category = typeof p.category === "string" ? p.category : "";
        const privacySensitive = isPrivacySensitiveText(`${String(p.title ?? "")} ${category}`);
        if (focus) {
          focus.values = focus.values.map((v) => scrubSensitiveText(v));
          if (typeof focus.scene === "string") focus.scene = scrubSensitiveText(focus.scene);
          if (Array.isArray(focus.tags)) focus.tags = focus.tags.map((t) => scrubSensitiveText(String(t)));
          if (privacySensitive) focus.thumbs = [];
        }
        const rawMode = bp.quoteMode === "B" || bp.quoteMode === "A2" ? bp.quoteMode : "A1";
        const commissionRate = templateCommissionByCategory.get(category) ?? cfgCommissionRate;
        map.set(String(p.id), {
          focus,
          publicArea: bp.onlineOnly === true
            ? "纯线上远程交付"
            : maskPublicArea(typeof bp.publicArea === "string" && bp.publicArea ? bp.publicArea : (typeof bp.area === "string" ? bp.area : (typeof bp.exactAddress === "string" ? bp.exactAddress : ""))),
          onlineOnly: bp.onlineOnly === true,
          quoteMode: rawMode,
          riskHigh: p.risk_tier === "high",
          lat: typeof cf.latitude === "number" ? cf.latitude : null,
          lng: typeof cf.longitude === "number" ? cf.longitude : null,
          category,
          commissionRate,
          valueType: templateValueTypeByCategory.get(category),
          commissionOverrideRate: templateCommissionByCategory.get(category) ?? null,
          startsAt: typeof cf.startsAt === "string" ? cf.startsAt : typeof bp.startsAt === "string" ? bp.startsAt : null,
          durationMinutes:
            typeof bp.durationMinutes === "number" && bp.durationMinutes > 0
              ? bp.durationMinutes
              : typeof cf.durationMinutes === "number" && cf.durationMinutes > 0
                ? cf.durationMinutes
                : null,
        });
      }
    } catch { /* 协议信息缺席按缺省字段渲染 */ }
    return map;
  };
  const loadDemanderProfiles = async (): Promise<Map<string, HallDemandOut["demander"]>> => {
    const map = new Map<string, HallDemandOut["demander"]>();
    const demanderIds = [...new Set(allDemands.map((d) => d.demander_id).filter(Boolean))] as string[];
    if (demanderIds.length === 0) return map;
    try {
      const { data: profs } = await svc
        .from("profiles")
        .select("id, name, credit_score, verification_status, avatar_preset, verification_real_name")
        .in("id", demanderIds);
      ensurePiiKeyConfigured();
      for (const pf of (profs ?? []) as Array<Record<string, unknown>>) {
        const pid = String(pf.id);
        const nm = typeof pf.name === "string" ? pf.name.trim() : "";
        const approved = pf.verification_status === "approved";
        const plainRealName = resolvePiiPlaintext(typeof pf.verification_real_name === "string" ? pf.verification_real_name : null);
        const displayName =
          approved && plainRealName && nm && nm === plainRealName.trim()
            ? `${nm.slice(0, 1)}**`
            : nm || "OTO 用户";
        map.set(pid, {
          id: pid,
          displayName,
          avatarPreset: typeof pf.avatar_preset === "string" ? pf.avatar_preset : "mint",
          creditScore: typeof pf.credit_score === "number" ? pf.credit_score : 0,
          verified: approved,
        });
      }
    } catch { /* 名片缺席按无渲染 */ }
    return map;
  };
  // 第1B刀：本页需求的波次标记（仅当前用户布尔面）。波次表仅 service_role 可读，
  // 本路由 svc 即服务客户端；未登录/查不到/异常一律回落空表（双标记 false），不阻断大厅。
  const loadWaveFlags = async (): Promise<Map<string, { isWave1Candidate: boolean; hasDeclinedWave1: boolean }>> => {
    const map = new Map<string, { isWave1Candidate: boolean; hasDeclinedWave1: boolean }>();
    if (!user?.id) return map;
    const ids = allDemands.map((d) => String(d.id)).filter(Boolean);
    if (ids.length === 0) return map;
    try {
      const { data: waveRows } = await svc
        .from("demand_dispatch_waves")
        .select("demand_id, status, wave1_ids, declined_ids")
        .in("demand_id", ids);
      const me = String(user.id);
      for (const row of (waveRows ?? []) as Array<Record<string, unknown>>) {
        const did = String(row.demand_id ?? "");
        if (!did) continue;
        map.set(did, {
          isWave1Candidate: row.status === "wave1_sent" && asWaveIdList(row.wave1_ids).includes(me),
          hasDeclinedWave1: asWaveIdList(row.declined_ids).includes(me),
        });
      }
    } catch { /* 波次表缺席/查询异常回落无标记 */ }
    return map;
  };
  // 第2A刀：本页家庭单的脱敏禁忌批量读取（按 account_group_id 去重单查；异常回落空表不阻断大厅）
  const loadHouseholdTaboos = async (): Promise<Map<string, string[]>> => {
    const groupIds = [...new Set(allDemands.map((d) => (d.account_group_id ? String(d.account_group_id) : "")).filter(Boolean))];
    if (groupIds.length === 0) return new Map();
    try {
      return await getMaskedHouseholdTaboosMap(svc, groupIds);
    } catch {
      return new Map();
    }
  };
  // 第3B刀双向拉黑：本页需求发布者与当前用户互黑集合批量单查（零 N+1）；未登录/异常回落空集不阻断大厅
  const loadBlockedDemanders = async (): Promise<Set<string>> => {
    if (!user?.id) return new Set();
    const ids = [...new Set(allDemands.map((d) => d.demander_id).filter(Boolean))] as string[];
    if (ids.length === 0) return new Set();
    try {
      return await loadBlockedPairIds(svc, String(user.id), ids);
    } catch {
      return new Set();
    }
  };
  const [multiProviderSeatCounts, protoById, demanderById, waveFlagByDemand, householdTaboosByGroup, blockedDemanderIds] = await Promise.all([
    loadSeatCounts(),
    loadProtos(),
    loadDemanderProfiles(),
    loadWaveFlags(),
    loadHouseholdTaboos(),
    loadBlockedDemanders(),
  ]);

  // 批19C 审计修正：ASSIGNED 仅 one_to_many 未满席时回大厅；其余 ASSIGNED 保持原大厅不可见口径。
  const demands = allDemands.filter((d) => {
    // 第3B刀：与我互黑的需求方单据不进大厅（组装输出前过滤）
    if (d.demander_id && blockedDemanderIds.has(String(d.demander_id))) return false;
    if (d.status === "ASSIGNED") {
      if (d.topology_mode !== "one_to_many") return false;
      const slots = Math.max(1, Number(d.provider_slots ?? 1) || 1);
      const taken = multiProviderSeatCounts.get(String(d.id)) ?? 0;
      if (taken >= slots) return false;
      return true;
    }
    return true;
  });

  // 第 5 批统一时窗：已接单时段经唯一纯函数推导下发（startsAt-only 单同样参与预亮）
  viewerGate.bookedSlots = bookedRows.flatMap((r) => {
    const pw = r.protocol_id ? protoById.get(String(r.protocol_id)) : undefined;
    const w = deriveDemandWindow({
      timeslot_start: r.timeslot_start,
      timeslot_end: r.timeslot_end,
      startsAt: pw?.startsAt ?? undefined,
      durationMinutes: pw?.durationMinutes ?? undefined,
    });
    return w ? [{ start: new Date(w.startMs).toISOString(), end: new Date(w.endMs).toISOString() }] : [];
  });

  // 时窗解析（第 5 批统一）：deriveDemandWindow（显式时段 > startsAt+时长）+ 坐标
  const windowOf = (
    row: { timeslot_start?: unknown; timeslot_end?: unknown; latitude?: unknown; longitude?: unknown },
    proto: ProtoInfo | undefined,
  ): EnrouteWindow | null => {
    const lat = typeof row.latitude === "number" ? row.latitude : (proto?.lat ?? null);
    const lng = typeof row.longitude === "number" ? row.longitude : (proto?.lng ?? null);
    const w = deriveDemandWindow({
      timeslot_start: row.timeslot_start,
      timeslot_end: row.timeslot_end,
      startsAt: proto?.startsAt ?? undefined,
      durationMinutes: proto?.durationMinutes ?? undefined,
    });
    if (!w || lat == null || lng == null) return null;
    return { lat, lng, startMs: w.startMs, endMs: w.endMs };
  };
  const activeWindows: EnrouteWindow[] = activeOrders
    .map((a) => windowOf(a, a.protocol_id ? protoById.get(String(a.protocol_id)) : undefined))
    .filter((w): w is EnrouteWindow => w != null);

  // 第 5 批真距离排序：精确距离仅作服务端排序键，对外距离仍粗化 0.5km（不泄精确坐标）
  const exactDistances: Array<number | null> = [];
  const out: HallDemandOut[] = demands.map((d) => {
    const proto = d.protocol_id ? protoById.get(String(d.protocol_id)) : undefined;
    const demLat = typeof d.latitude === "number" ? d.latitude : (proto?.lat ?? null);
    const demLng = typeof d.longitude === "number" ? d.longitude : (proto?.lng ?? null);
    const onlineOnly = !!proto?.onlineOnly;
    const publicArea = proto?.publicArea ?? null;
    const exactDistance =
      !onlineOnly && viewerPoint && demLat != null && demLng != null
        ? distanceKm(viewerPoint, { lat: demLat, lng: demLng })
        : null;
    exactDistances.push(exactDistance);
    const distance = exactDistance !== null ? Math.round(exactDistance * 2) / 2 : null;
    const pubPoint =
      demLat != null && demLng != null
        ? jitterPoint(String(d.id), demLat, demLng)
        : geoFromName(publicArea ?? "", CHENGDU);
    const hay = `${proto?.category ?? ""} ${proto?.focus?.scene ?? ""} ${(proto?.focus?.tags ?? []).join(" ")}`;
    const skillHit = skillsOverlap(vp.skills, hay);
    const matchLabel = onlineOnly
      ? "远程单 · 不限距离"
      : distance != null && distance <= 5 && skillHit
        ? "技能与距离高度匹配"
        : distance != null && distance <= 5
          ? "距离较近"
          : skillHit
            ? "技能匹配"
            : null;
    // 批19B 顺路判定（纯本地时空计算；冲突/无窗口不标）
    const enrouteHit = onlineOnly ? null : evaluateEnroute(windowOf(d, proto), activeWindows);
    const demandPrice = (d.price as number | null) ?? (d.budget as number | null) ?? 0;
    const commissionBd = commissionPolicy && demandPrice > 0
      ? computeCommission(demandPrice, {
          valueType: proto?.valueType,
          category: proto?.category,
          riskTier: proto?.riskHigh ? "high" : null,
          policy: commissionPolicy,
          overrideRate: proto?.commissionOverrideRate ?? null,
        })
      : null;
    return {
      id: String(d.id),
      title: scrubSensitiveText(String(d.title ?? "")),
      description: d.description ? scrubSensitiveText(String(d.description)) : null,
      status: String(d.status ?? ""),
      price: (d.price as number | null) ?? null,
      budget: (d.budget as number | null) ?? null,
      demander_id: (d.demander_id as string | null) ?? null,
      timeslot_start: (d.timeslot_start as string | null) ?? null,
      timeslot_end: (d.timeslot_end as string | null) ?? null,
      startsAt: proto?.startsAt ?? null,
      durationMinutes: proto?.durationMinutes ?? null,
      created_at: String(d.created_at ?? ""),
      area: publicArea,
      focus: proto?.focus ?? null,
      allowProviderQuote: proto ? proto.quoteMode !== "A1" : false,
      quoteMode: proto?.quoteMode ?? "A1",
      onlineOnly,
      distanceKm: distance,
      publicLat: pubPoint.lat,
      publicLng: pubPoint.lng,
      riskHigh: !!proto?.riskHigh,
      matchLabel,
      commissionRate: commissionBd ? commissionBd.effectiveRate : (proto?.commissionRate ?? cfgCommissionRate),
      commissionYuan: commissionBd ? commissionBd.commissionYuan : (demandPrice > 0 ? Math.round(demandPrice * (proto?.commissionRate ?? cfgCommissionRate) * 100) / 100 : 0),
      valueType: proto?.valueType,
      commissionOverrideRate: proto?.commissionOverrideRate ?? null,
      isTargetedForMe: !!d.target_provider_id && String(d.target_provider_id) === String(user.id),
      accountGroupId: d.account_group_id ? String(d.account_group_id) : null,
      isHouseholdFixedForMe: !!d.account_group_id && myFixedGroupIds.has(String(d.account_group_id)),
      householdTaboos: d.account_group_id ? (householdTaboosByGroup.get(String(d.account_group_id)) ?? []) : [],
      isWave1Candidate: waveFlagByDemand.get(String(d.id))?.isWave1Candidate ?? false,
      hasDeclinedWave1: waveFlagByDemand.get(String(d.id))?.hasDeclinedWave1 ?? false,
      targetProtected: !!d.target_provider_id && isTargetProtected(typeof d.created_at === "string" ? d.created_at : null, Date.now()),
      enroute: enrouteHit
        ? {
            distanceKm: enrouteHit.distanceKm,
            bufferMinutes: enrouteHit.bufferMinutes,
            label: `顺路好单（距您上一单仅 ${enrouteHit.distanceKm.toFixed(1)}km · 时段可衔接）`,
          }
        : null,
      demander: d.demander_id ? (demanderById.get(String(d.demander_id)) ?? null) : null,
    };
  });
  // 稳定按精确距离升序（无距离沉底；同距保持 created_at 倒序原序，禁排序魔改前端四键语义之外的漂移）
  const sortedOut = out
    .map((item, idx) => ({ item, idx, exact: exactDistances[idx] ?? null }))
    .sort((a, b) => {
      if (a.exact === null && b.exact === null) return a.idx - b.idx;
      if (a.exact === null) return 1;
      if (b.exact === null) return -1;
      return a.exact - b.exact || a.idx - b.idx;
    })
    .map((x) => x.item);
  return NextResponse.json({ demands: sortedOut, viewerGate, commissionPolicy });
});
