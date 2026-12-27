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
  protocol_id: string | null;
  timeslot_start: string | null;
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

function jitterPoint(id: string, lat: number, lng: number): { lat: number; lng: number } {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const dLat = (((h % 1000) / 1000) - 0.5) * 0.03;
  const dLng = ((((h >> 8) % 1000) / 1000) - 0.5) * 0.03;
  return { lat: lat + dLat, lng: lng + dLng };
}

function skillsOverlap(viewerSkills: unknown, haystack: string): boolean {
  const list: string[] = Array.isArray(viewerSkills)
    ? viewerSkills.map(String)
    : typeof viewerSkills === "string" && viewerSkills
      ? (() => { try { const v = JSON.parse(viewerSkills); return Array.isArray(v) ? v.map(String) : [viewerSkills]; } catch { return viewerSkills.split(/[,，]/); } })()
      : [];
  const h = haystack.toLowerCase();
  return list.some((s) => s.trim().length >= 2 && h.includes(s.trim().toLowerCase()));
}

export const GET = withAuth(async (_req, user) => {
  const svc = getServiceClient();

  // 本人防呆信号 + 接单坐标（一次查齐）
  const { data: viewerProf } = await svc
    .from("profiles")
    .select("latitude, longitude, verification_status, skills_gate, skills_risk_tier, verification_certificates, skills")
    .eq("id", user.id)
    .maybeSingle();
  const vp = (viewerProf ?? {}) as {
    latitude?: number | null; longitude?: number | null;
    verification_status?: string | null; skills_gate?: string | null;
    skills_risk_tier?: string | null; verification_certificates?: unknown; skills?: unknown;
  };
  const viewerPoint =
    typeof vp.latitude === "number" && typeof vp.longitude === "number"
      ? { lat: vp.latitude, lng: vp.longitude }
      : null;
  const certs = vp.verification_certificates;
  const hasCert = Array.isArray(certs) ? certs.length > 0 : !!certs;
  const viewerGate: ViewerGate = {
    verified: vp.verification_status === "approved",
    skillsGate: vp.skills_gate ?? null,
    highRiskNoCert: vp.skills_risk_tier === "high" && !hasCert,
    hasLocation: !!viewerPoint,
    bookedSlots: [],
  };
  try {
    const { data: booked } = await svc
      .from("demands")
      .select("timeslot_start, timeslot_end")
      .eq("matched_provider_id", user.id)
      .in("status", [...BOOKED_ACTIVE_STATUSES])
      .not("timeslot_start", "is", null);
    viewerGate.bookedSlots = ((booked ?? []) as Array<{ timeslot_start: string | null; timeslot_end: string | null }>).map(
      (r) => ({ start: r.timeslot_start, end: r.timeslot_end }),
    );
  } catch {
    /* 时段预检读失败不阻断大厅（assign 侧仍兜底） */
  }

  const { data: rows, error } = await svc
    .from("demands")
    .select("id, title, description, status, price, budget, demander_id, protocol_id, timeslot_start, timeslot_end, created_at, latitude, longitude, target_provider_id, topology_mode, provider_slots, matched_provider_id, account_group_id")
    .in("status", ["OPEN", "BOOKED", "ASSIGNED"])
    .not("title", "ilike", "%调试%")
    .not("title", "ilike", "%E2E%")
    .not("title", "ilike", "%冒烟%")
    .order("created_at", { ascending: false })
    .limit(50);
  if (error) {
    return NextResponse.json({ error: "大厅加载失败，请稍后再试" }, { status: 500 });
  }
  const allDemands = (rows ?? []) as Array<Record<string, unknown>>;
  // 批20 D：我被哪些家庭列为严选固定师傅（大厅卡片优先置顶标记；表缺席按无）
  const myFixedGroupIds = new Set<string>();
  try {
    const { data: fixedRows } = await svc
      .from("household_fixed_providers")
      .select("group_id")
      .eq("provider_id", user.id);
    for (const r of (fixedRows ?? []) as Array<{ group_id?: string }>) {
      if (r.group_id) myFixedGroupIds.add(String(r.group_id));
    }
  } catch { /* 家庭表缺席无置顶 */ }
  // 批19C 审计修正：ASSIGNED 仅 one_to_many 未满席时回大厅；其余 ASSIGNED 保持原大厅不可见口径。
  const demandIdsForSeats = allDemands
    .filter((d) => d.topology_mode === "one_to_many" && d.status === "ASSIGNED")
    .map((d) => String(d.id));
  let multiProviderSeatCounts = new Map<string, number>();
  if (demandIdsForSeats.length > 0) {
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
      multiProviderSeatCounts = new Map([...byDemand].map(([id, set]) => [id, set.size]));
    }
  }
  const demands = allDemands.filter((d) => {
    if (d.status === "ASSIGNED") {
      if (d.topology_mode !== "one_to_many") return false;
      const slots = Math.max(1, Number(d.provider_slots ?? 1) || 1);
      const taken = multiProviderSeatCounts.get(String(d.id)) ?? 0;
      if (taken >= slots) return false;
      // 席位计数查失败时保守回退：首席已占位显示为可接，第二席位由 assign 接口最终校验。
      return true;
    }
    return true;
  });
  // 批19B 顺路参谋数据源：本人已接未完成订单（ASSIGNED/BOOKED/在途 + HELD 合同对应单）的坐标与时窗（脱敏区位口径）
  type ActiveOrderRow = {
    id: unknown; latitude: unknown; longitude: unknown; timeslot_start: unknown; timeslot_end: unknown; protocol_id: unknown;
  };
  let activeOrders: ActiveOrderRow[] = [];
  try {
    const { data: act } = await svc
      .from("demands")
      .select("id, latitude, longitude, timeslot_start, timeslot_end, protocol_id")
      .eq("matched_provider_id", user.id)
      .in("status", [...BOOKED_ACTIVE_STATUSES])
      .limit(20);
    activeOrders = (act ?? []) as ActiveOrderRow[];
    const seen = new Set(activeOrders.map((a) => String(a.id)));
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
      activeOrders = [...activeOrders, ...((extra ?? []) as ActiveOrderRow[])];
    }
  } catch {
    activeOrders = [];
  }
  const pids = [
    ...new Set([
      ...demands.map((d) => d.protocol_id),
      ...activeOrders.map((a) => a.protocol_id),
    ].filter(Boolean)),
  ] as string[];
  type ProtoInfo = {
    focus: ReturnType<typeof extractDomainFocus>;
    publicArea: string | null;
    onlineOnly: boolean;
    quoteMode: "A1" | "A2" | "B";
    riskHigh: boolean;
    lat: number | null;
    lng: number | null;
    category: string;
    /** 模块3 接单前试算：平台抽佣比例（协议定义口径，缺省 15% 与建约兜底一致）。 */
    commissionRate: number;
    valueType?: CommissionValueType;
    commissionOverrideRate?: number | null;
    startsAt: string | null;
    durationMinutes: number | null;
  };
  const protoById = new Map<string, ProtoInfo>();
  // 模块10 真实佣金口径：全站配置费率 + 行业模板覆盖（与结算 getConfig 同源，消灭前端写死 0.15 打架）
  // 批11：有 commissionPolicy 时按三维引擎对本单价试算（effectiveRate + commissionYuan），无策略回落扁平率。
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
  if (pids.length > 0) {
    const { data: protos } = await svc.from("protocols").select("id, category_fields, risk_tier, category").in("id", pids);
    for (const p of (protos ?? []) as Array<Record<string, unknown>>) {
      const cf = (p.category_fields ?? {}) as Record<string, unknown>;
      const bp = ((cf.bizParams ?? {}) as Record<string, unknown>) ?? {};
      const focus = extractDomainFocus(cf);
      const category = typeof p.category === "string" ? p.category : "";
      const privacySensitive = isPrivacySensitiveText(`${String(p.title ?? "")} ${category}`);
      if (focus) {
        focus.values = focus.values.map((v) => scrubSensitiveText(v));
        if (privacySensitive) focus.thumbs = [];
      }
      const rawMode = bp.quoteMode === "B" || bp.quoteMode === "A2" ? bp.quoteMode : "A1";
      const commissionRate = templateCommissionByCategory.get(category) ?? cfgCommissionRate;
      protoById.set(String(p.id), {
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
  }

  // 需求方公开名片摘要（白名单列；真名仅服务端比对掩码，绝不下发）
  const demanderIds = [...new Set(demands.map((d) => d.demander_id).filter(Boolean))] as string[];
  const demanderById = new Map<string, HallDemandOut["demander"]>();
  if (demanderIds.length > 0) {
    const { data: profs } = await svc
      .from("profiles")
      .select("id, name, credit_score, verification_status, avatar_preset, verification_real_name")
      .in("id", demanderIds);
    ensurePiiKeyConfigured();
    for (const pf of (profs ?? []) as Array<Record<string, unknown>>) {
      const pid = String(pf.id);
      const nm = typeof pf.name === "string" ? pf.name.trim() : "";
      const approved = pf.verification_status === "approved";
      // 批11：真名密文落库，服务端解码后比对（历史明文行 resolve 原样返回）
      const plainRealName = resolvePiiPlaintext(typeof pf.verification_real_name === "string" ? pf.verification_real_name : null);
      const displayName =
        approved && plainRealName && nm && nm === plainRealName.trim()
          ? `${nm.slice(0, 1)}**`
          : nm || "OTO 用户";
      demanderById.set(pid, {
        id: pid,
        displayName,
        avatarPreset: typeof pf.avatar_preset === "string" ? pf.avatar_preset : "mint",
        creditScore: typeof pf.credit_score === "number" ? pf.credit_score : 0,
        verified: approved,
      });
    }
  }

  // 批19B 时窗解析：timeslot 优先，其次协议 startsAt + 时长（缺省 120 分钟）；坐标同大厅距离口径
  const windowOf = (
    row: { timeslot_start?: unknown; timeslot_end?: unknown; latitude?: unknown; longitude?: unknown },
    proto: ProtoInfo | undefined,
  ): EnrouteWindow | null => {
    const lat = typeof row.latitude === "number" ? row.latitude : (proto?.lat ?? null);
    const lng = typeof row.longitude === "number" ? row.longitude : (proto?.lng ?? null);
    const startRaw = typeof row.timeslot_start === "string" ? row.timeslot_start : (proto?.startsAt ?? null);
    const startMs = startRaw ? Date.parse(startRaw) : NaN;
    if (lat == null || lng == null || !Number.isFinite(startMs)) return null;
    const endRaw = typeof row.timeslot_end === "string" ? row.timeslot_end : null;
    const endParsed = endRaw ? Date.parse(endRaw) : NaN;
    const endMs = Number.isFinite(endParsed) ? endParsed : startMs + (proto?.durationMinutes ?? 120) * 60000;
    if (!(endMs > startMs)) return null;
    return { lat, lng, startMs, endMs };
  };
  const activeWindows: EnrouteWindow[] = activeOrders
    .map((a) => windowOf(a, a.protocol_id ? protoById.get(String(a.protocol_id)) : undefined))
    .filter((w): w is EnrouteWindow => w != null);

  const out: HallDemandOut[] = demands.map((d) => {
    const proto = d.protocol_id ? protoById.get(String(d.protocol_id)) : undefined;
    const demLat = typeof d.latitude === "number" ? d.latitude : (proto?.lat ?? null);
    const demLng = typeof d.longitude === "number" ? d.longitude : (proto?.lng ?? null);
    const onlineOnly = !!proto?.onlineOnly;
    const publicArea = proto?.publicArea ?? null;
    const distance =
      !onlineOnly && viewerPoint && demLat != null && demLng != null
        ? Math.round(distanceKm(viewerPoint, { lat: demLat, lng: demLng }) * 10) / 10
        : null;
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
      title: String(d.title ?? ""),
      description: d.description ? scrubSensitiveText(String(d.description)) : null,
      status: String(d.status ?? ""),
      price: (d.price as number | null) ?? null,
      budget: (d.budget as number | null) ?? null,
      demander_id: (d.demander_id as string | null) ?? null,
      protocol_id: (d.protocol_id as string | null) ?? null,
      timeslot_start: (d.timeslot_start as string | null) ?? null,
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
      targetProtected: !!d.target_provider_id && isTargetProtected(typeof d.created_at === "string" ? d.created_at : null, Date.now()),
      enroute: enrouteHit
        ? {
            distanceKm: enrouteHit.distanceKm,
            bufferMinutes: enrouteHit.bufferMinutes,
            label: `🎯 顺路好单（距您上一单仅 ${enrouteHit.distanceKm.toFixed(1)}km · 时段可衔接）`,
          }
        : null,
      demander: d.demander_id ? (demanderById.get(String(d.demander_id)) ?? null) : null,
    };
  });
  return NextResponse.json({ demands: out, viewerGate, commissionPolicy });
});
