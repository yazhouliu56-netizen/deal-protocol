import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { extractDomainFocus } from "@/lib/demand/domain-focus";
import { maskPublicArea, scrubSensitiveText } from "@/lib/demand/public-area";
import { distanceKm, geoFromName } from "@/base/geo/geo";
import { isPrivacySensitiveText } from "@/base/safe/content-compliance";
import { BOOKED_ACTIVE_STATUSES } from "@/lib/demand/booking";
import { getConfig } from "@/lib/platform/config";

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
    .select("id, title, description, status, price, budget, demander_id, protocol_id, timeslot_start, created_at, latitude, longitude")
    .in("status", ["OPEN", "BOOKED"])
    .not("title", "ilike", "%调试%")
    .not("title", "ilike", "%E2E%")
    .not("title", "ilike", "%冒烟%")
    .order("created_at", { ascending: false })
    .limit(50);
  if (error) {
    return NextResponse.json({ error: "大厅加载失败，请稍后再试" }, { status: 500 });
  }
  const demands = (rows ?? []) as Array<Record<string, unknown>>;
  const pids = [...new Set(demands.map((d) => d.protocol_id).filter(Boolean))] as string[];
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
  };
  const protoById = new Map<string, ProtoInfo>();
  // 模块10 真实佣金口径：全站配置费率 + 行业模板覆盖（与结算 getConfig 同源，消灭前端写死 0.15 打架）
  let cfgCommissionRate = 0;
  const templateCommissionByCategory = new Map<string, number>();
  try {
    const cfg = await getConfig();
    const cr = Number(cfg?.fees?.commissionRate);
    if (Number.isFinite(cr) && cr >= 0 && cr <= 1) cfgCommissionRate = cr;
    const { data: tpls } = await svc
      .from("ammo_templates")
      .select("category, pricing_config")
      .eq("enabled", true)
      .limit(300);
    for (const r of (tpls ?? []) as Array<{ category?: string; pricing_config?: { commissionRateOverride?: unknown } }>) {
      const ov = Number(r.pricing_config?.commissionRateOverride);
      if (r.category && Number.isFinite(ov) && ov >= 0 && ov <= 1) {
        templateCommissionByCategory.set(String(r.category), ov);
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
    for (const pf of (profs ?? []) as Array<Record<string, unknown>>) {
      const pid = String(pf.id);
      const nm = typeof pf.name === "string" ? pf.name.trim() : "";
      const approved = pf.verification_status === "approved";
      const displayName =
        approved && typeof pf.verification_real_name === "string" && nm && nm === String(pf.verification_real_name).trim()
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
      commissionRate: proto?.commissionRate ?? cfgCommissionRate,
      demander: d.demander_id ? (demanderById.get(String(d.demander_id)) ?? null) : null,
    };
  });
  return NextResponse.json({ demands: out, viewerGate });
});
