import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { isAdminProfile } from "@/lib/role";
import { sanitizeStoredProofImages, sanitizeInspectDescription } from "@/base/ai/proof-inspect";
import { getConfig } from "@/lib/platform/config";
import { receiveChannelFee } from "@/lib/channel-fee";

/**
 * 模块7 管理员争议全证据包（按 disputeId 拉齐，仅管理员）：
 * ① IM 记录 ② 发单现场图 + 各期完工原图 ③ 双方反证图文
 * ④ AI 建议（随争议行下发，此处汇总）⑤ 本案 SOS + 守护轨迹摘要 + 比例结算预览参数
 * 坐标在本接口出口四舍三入脱敏；图片为存证 dataUrl/受控 URL 原样回（管理员专属）。
 */

function parseEvidence(v: unknown): { text: string; photos: string[] } {
  if (typeof v === "string") return { text: v, photos: [] };
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    const text = typeof o.text === "string" ? o.text : typeof o.content === "string" ? o.content : "";
    const rawPhotos = (Array.isArray(o.photos) ? o.photos : Array.isArray(o.images) ? o.images : []) as unknown[];
    const photos = rawPhotos.filter(
      (p): p is string => typeof p === "string" && (p.startsWith("data:image/") || p.startsWith("http")),
    );
    return { text, photos: photos.slice(0, 6) };
  }
  if (Array.isArray(v)) {
    const photos = v.filter(
      (p): p is string => typeof p === "string" && (p.startsWith("data:image/") || p.startsWith("http")),
    );
    return { text: "", photos: photos.slice(0, 6) };
  }
  return { text: "", photos: [] };
}

function collectScenePhotos(categoryFields: unknown): string[] {
  if (!categoryFields || typeof categoryFields !== "object") return [];
  const cf = categoryFields as Record<string, unknown>;
  const bp = (cf.bizParams ?? {}) as Record<string, unknown>;
  const sources = [cf.photos, cf.images, cf.photoUrls, bp.photos, bp.images, bp.photoUrls, bp.imageUrls];
  const out: string[] = [];
  for (const s of sources) {
    if (Array.isArray(s)) {
      for (const p of s) {
        if (typeof p === "string" && (p.startsWith("data:image/") || p.startsWith("http"))) out.push(p);
      }
    }
  }
  return out.slice(0, 6);
}

export const GET = withAuth(async (req, user) => {
  const svc = getServiceClient();
  const { data: profile } = await svc.from("profiles").select("role, roles").eq("id", user.id).maybeSingle();
  if (!isAdminProfile(profile as { role?: string; roles?: unknown } | null)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  const disputeId = new URL(req.url).searchParams.get("disputeId") ?? "";
  if (!disputeId) return NextResponse.json({ error: "缺少 disputeId" }, { status: 400 });

  const { data: disputeRow } = await svc.from("disputes").select("*").eq("id", disputeId).maybeSingle();
  if (!disputeRow) {
    // 遗留 order_disputes：只读标识返回（页面據此禁裁决）
    const { data: legacy } = await svc.from("order_disputes").select("*").eq("id", disputeId).maybeSingle();
    if (!legacy) return NextResponse.json({ error: "争议不存在" }, { status: 404 });
    const l = legacy as Record<string, unknown>;
    return NextResponse.json({
      legacy: true,
      disputeId,
      contractId: null,
      demandId: (l.order_id as string | null) ?? null,
      amountYuan: null,
      messages: [],
      scenePhotos: [],
      proofs: [],
      initiatorEvidence: parseEvidence(l.evidence ?? l.evidence_urls),
      responderEvidence: { text: "", photos: [] },
      aiSuggestion: null,
      sos: null,
      trailSummary: null,
      preview: null,
    });
  }
  const d = disputeRow as Record<string, unknown>;
  const contractId = String(d.contract_id ?? "");

  const { data: contractRow } = await svc
    .from("contracts")
    .select("id, amount, demand_id, customer_id, provider_id")
    .eq("id", contractId)
    .maybeSingle();
  const c = contractRow as {
    amount?: number | null; demand_id?: string | null; customer_id?: string | null; provider_id?: string | null;
  } | null;
  const demandId = c?.demand_id ?? null;

  const [msgRes, proofRes] = await Promise.all([
    svc
      .from("contract_messages")
      .select("id, sender_role, msg_type, content, attachment_meta, created_at")
      .eq("contract_id", contractId)
      .order("created_at", { ascending: true })
      .limit(80),
    svc
      .from("evidence_log")
      .select("payload, created_at")
      .eq("order_id", contractId)
      .eq("event_type", "proof_upload")
      .order("created_at", { ascending: false })
      .limit(10),
  ]);
  const messages = ((msgRes.data ?? []) as Array<Record<string, unknown>>).map((m) => {
    const meta = (m.attachment_meta ?? null) as { dataUrl?: string } | null;
    return {
      id: String(m.id),
      senderRole: String(m.sender_role ?? ""),
      msgType: String(m.msg_type ?? "text"),
      content: String(m.content ?? ""),
      image: m.msg_type === "image" && typeof meta?.dataUrl === "string" ? meta.dataUrl : null,
      createdAt: String(m.created_at ?? ""),
    };
  });
  const proofs = ((proofRes.data ?? []) as Array<{ payload?: Record<string, unknown>; created_at?: string }>).map((r) => ({
    milestoneId: typeof r.payload?.milestoneId === "string" ? r.payload.milestoneId : null,
    title: typeof r.payload?.description === "string" ? sanitizeInspectDescription(r.payload.description) : "",
    images: sanitizeStoredProofImages(r.payload?.images),
    createdAt: r.created_at ?? null,
  })).filter((p) => p.images.length > 0);

  // 发单现场图：经需求行找协议行 category_fields
  let scenePhotos: string[] = [];
  let protocolId: string | null = null;
  if (demandId) {
    const { data: demRow } = await svc.from("demands").select("protocol_id").eq("id", demandId).maybeSingle();
    protocolId = (demRow as { protocol_id?: string | null } | null)?.protocol_id ?? null;
    if (protocolId) {
      const { data: protoRow } = await svc.from("protocols").select("category_fields").eq("id", protocolId).maybeSingle();
      scenePhotos = collectScenePhotos((protoRow as { category_fields?: unknown } | null)?.category_fields);
    }
  }

  // 本案 SOS（经协议行）+ 守护轨迹摘要（经需求行）
  let sos: { triggeredBy: string | null; createdAt: string | null } | null = null;
  if (protocolId) {
    const { data: sosRows } = await svc
      .from("evidence_log")
      .select("payload, captured_by, created_at")
      .eq("protocol_id", protocolId)
      .eq("event_type", "sos")
      .order("created_at", { ascending: false })
      .limit(1);
    const first = ((sosRows ?? [])[0] ?? null) as { payload?: Record<string, unknown>; captured_by?: string | null; created_at?: string | null } | null;
    if (first) {
      sos = {
        triggeredBy: typeof first.payload?.triggered_by === "string" ? first.payload.triggered_by : (first.captured_by ?? null),
        createdAt: first.created_at ?? null,
      };
    }
  }
  let trailSummary: { points: number; lastAt: string | null; lastLat: number | null; lastLng: number | null } | null = null;
  if (demandId) {
    const { count } = await svc
      .from("guard_breadcrumbs")
      .select("id", { count: "exact", head: true })
      .eq("demand_id", demandId);
    const { data: lastRows } = await svc
      .from("guard_breadcrumbs")
      .select("lat, lng, created_at")
      .eq("demand_id", demandId)
      .order("created_at", { ascending: false })
      .limit(1);
    const last = ((lastRows ?? [])[0] ?? null) as { lat?: number | null; lng?: number | null; created_at?: string | null } | null;
    if ((count ?? 0) > 0) {
      const r3 = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v * 1000) / 1000 : null);
      trailSummary = { points: count ?? 0, lastAt: last?.created_at ?? null, lastLat: r3(last?.lat), lastLng: r3(last?.lng) };
    }
  }

  // 比例结算预览参数：与 settleDisputeByRatio 同源（佣金率 + 支付通道费率）
  let preview: { totalYuan: number; commissionRate: number; channelProvider: string | null; channelRates: { wechat: number; alipay: number; stripe: number } } | null = null;
  {
    const totalYuan = Number(c?.amount ?? 0);
    let commissionRate = 0;
    let channelRates = { wechat: 0, alipay: 0, stripe: 0 };
    try {
      const cfg = await getConfig();
      const r = cfg.fees.commissionRate ?? 0;
      commissionRate = Number.isFinite(r) && r >= 0 && r <= 1 ? r : 0;
      channelRates = cfg.fees.channelRates ?? channelRates;
    } catch { /* fail-safe 0 */ }
    let channelProvider: string | null = null;
    try {
      const { data: payRows } = await svc
        .from("payments")
        .select("provider")
        .eq("contract_id", contractId)
        .eq("status", "SUCCEEDED")
        .order("created_at", { ascending: false })
        .limit(1);
      channelProvider = (((payRows ?? [])[0] ?? null) as { provider?: string } | null)?.provider ?? null;
    } catch { /* 通道缺席回落 0 */ }
    void receiveChannelFee; // 预览公式与结算同形，前端按 rates 复算（见页面 preview 计算）
    preview = { totalYuan, commissionRate, channelProvider, channelRates };
  }

  return NextResponse.json({
    legacy: false,
    disputeId,
    contractId,
    demandId,
    amountYuan: Number(c?.amount ?? 0),
    messages,
    scenePhotos,
    proofs,
    initiatorEvidence: parseEvidence(d.evidence),
    responderEvidence: parseEvidence(d.responder_evidence),
    aiSuggestion: d.ai_suggested_ratio != null || d.ai_rationale != null
      ? { ratio: typeof d.ai_suggested_ratio === "number" ? d.ai_suggested_ratio : null, rationale: typeof d.ai_rationale === "string" ? d.ai_rationale : null }
      : null,
    sos,
    trailSummary,
    preview,
  });
});
