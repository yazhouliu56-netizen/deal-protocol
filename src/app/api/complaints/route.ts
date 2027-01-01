import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { maskEvidencePii } from "@/base/ai/evidence-normalize";

/**
 * 第3A刀用户侧投诉提交（复用 evidence_log，零迁移）：
 * event_type=complaint、order_id 显式 null 避老 orders FK（guard/recording 先例），
 * payload.target_user_id 与管理员处置 complaint-target 显式键完全对齐。
 * 严重安全类（harassment_safety/solicitation_loan）且服务端核实存在交易/同家庭关系时
 * 未决先封：双表停单 + 双向拉黑隔离；无关系陌生举报只入库待管理员核查，绝不自动冻结。
 */
const CATEGORIES = [
  "harassment_safety",
  "property_damage",
  "off_platform_fee",
  "solicitation_loan",
  "service_breach",
  "other",
] as const;
type ComplaintCategory = (typeof CATEGORIES)[number];
// 仅两类严重安全/欺诈类走先封通道（防同行恶意借投诉封号）；其余由管理员处置升级。
const HIGH_CATEGORIES: ReadonlySet<string> = new Set(["harassment_safety", "solicitation_loan"]);

type Svc = ReturnType<typeof getServiceClient>;

function asId(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v.trim().slice(0, 128) : null;
}

async function pairExists(
  svc: Svc,
  table: string,
  colA: string,
  valA: string,
  colB: string,
  valB: string,
): Promise<boolean> {
  const { data } = await svc.from(table).select("id").eq(colA, valA).eq(colB, valB).maybeSingle();
  return !!data;
}

/** 服务端核实举报人与被举报方存在真实业务关系（合同/协议/需求任一对位，或同一家庭成员）。 */
async function verifiedRelation(
  svc: Svc,
  reporterId: string,
  targetId: string,
  refs: { contractId: string | null; protocolId: string | null; demandId: string | null },
): Promise<boolean> {
  try {
    if (refs.contractId) {
      const { data } = await svc
        .from("contracts")
        .select("customer_id, provider_id")
        .eq("id", refs.contractId)
        .maybeSingle();
      const r = data as { customer_id?: string | null; provider_id?: string | null } | null;
      const parties = [r?.customer_id, r?.provider_id];
      if (parties.includes(reporterId) && parties.includes(targetId)) return true;
    }
    if (refs.protocolId) {
      const { data } = await svc
        .from("protocols")
        .select("demander_id, provider_id")
        .eq("id", refs.protocolId)
        .maybeSingle();
      const r = data as { demander_id?: string | null; provider_id?: string | null } | null;
      const parties = [r?.demander_id, r?.provider_id];
      if (parties.includes(reporterId) && parties.includes(targetId)) return true;
    }
    if (refs.demandId) {
      const { data } = await svc
        .from("demands")
        .select("demander_id, matched_provider_id, target_provider_id")
        .eq("id", refs.demandId)
        .maybeSingle();
      const r = data as { demander_id?: string | null; matched_provider_id?: string | null; target_provider_id?: string | null } | null;
      const parties = [r?.demander_id, r?.matched_provider_id, r?.target_provider_id];
      if (parties.includes(reporterId) && parties.includes(targetId)) return true;
    }
    // 交易对位（不依赖客户端传入单据 ID，防伪造关联绕过核实）
    if (await pairExists(svc, "contracts", "customer_id", reporterId, "provider_id", targetId)) return true;
    if (await pairExists(svc, "contracts", "customer_id", targetId, "provider_id", reporterId)) return true;
    if (await pairExists(svc, "protocols", "demander_id", reporterId, "provider_id", targetId)) return true;
    if (await pairExists(svc, "protocols", "demander_id", targetId, "provider_id", reporterId)) return true;
    if (await pairExists(svc, "demands", "demander_id", reporterId, "matched_provider_id", targetId)) return true;
    if (await pairExists(svc, "demands", "demander_id", targetId, "matched_provider_id", reporterId)) return true;
    // 同一家庭（account_groups 成员交集）
    const [{ data: mine }, { data: theirs }] = await Promise.all([
      svc.from("group_members").select("group_id").eq("user_id", reporterId),
      svc.from("group_members").select("group_id").eq("user_id", targetId),
    ]);
    const theirGroups = new Set(((theirs ?? []) as Array<{ group_id?: unknown }>).map((r) => String(r.group_id ?? "")));
    return ((mine ?? []) as Array<{ group_id?: unknown }>).some((r) => theirGroups.has(String(r.group_id ?? "")));
  } catch {
    return false;
  }
}

export const POST = withAuth(async (req, user) => {
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const targetUserId = asId(body.targetUserId ?? body.target_user_id);
  if (!targetUserId) {
    return NextResponse.json({ error: "缺少被举报用户（targetUserId）" }, { status: 400 });
  }
  if (targetUserId === user.id) {
    return NextResponse.json({ error: "不能举报自己" }, { status: 400 });
  }
  const categoryRaw = typeof body.category === "string" ? body.category : "";
  if (!(CATEGORIES as readonly string[]).includes(categoryRaw)) {
    return NextResponse.json({ error: "投诉分类不合法" }, { status: 400 });
  }
  const category = categoryRaw as ComplaintCategory;
  const reasonRaw = typeof body.reason === "string" ? body.reason : typeof body.description === "string" ? body.description : "";
  const reason = reasonRaw.trim();
  if (reason.length < 4) {
    return NextResponse.json({ error: "请填写至少 4 字的事实说明，便于平台核查" }, { status: 400 });
  }
  if (reason.length > 1000) {
    return NextResponse.json({ error: "事实说明请控制在 1000 字以内" }, { status: 400 });
  }
  const severity: "high" | "normal" = HIGH_CATEGORIES.has(category) ? "high" : "normal";
  const maskedReason = maskEvidencePii(reason);
  const evidenceTextRaw = typeof body.evidenceText === "string" ? body.evidenceText.trim() : "";
  const refs = {
    contractId: asId(body.contractId ?? body.contract_id),
    demandId: asId(body.demandId ?? body.demand_id),
    protocolId: asId(body.protocolId ?? body.protocol_id),
  };

  const svc = getServiceClient();
  const relation = severity === "high" ? await verifiedRelation(svc, user.id, targetUserId, refs) : false;
  let autoFrozen = false;
  if (severity === "high" && relation) {
    // 未决先封（安全容错：冻结/隔离失败均不阻断投诉入库，管理员仍可处置）
    try {
      await svc.from("provider_categories").update({ is_online: false }).eq("user_id", targetUserId);
    } catch { /* 停单失败不阻断入库 */ }
    try {
      await svc.from("profiles").update({ is_online: false }).eq("id", targetUserId);
    } catch { /* 停单失败不阻断入库 */ }
    try {
      await svc
        .from("user_blocks")
        .upsert({ blocker_id: user.id, blocked_id: targetUserId }, { onConflict: "blocker_id,blocked_id", ignoreDuplicates: true });
      await svc
        .from("user_blocks")
        .upsert({ blocker_id: targetUserId, blocked_id: user.id }, { onConflict: "blocker_id,blocked_id", ignoreDuplicates: true });
    } catch { /* 隔离失败不阻断入库 */ }
    autoFrozen = true;
  }

  const payload: Record<string, unknown> = {
    target_user_id: targetUserId,
    category,
    severity,
    reason: maskedReason,
    reporter_id: user.id,
    verified_relation: relation,
    auto_frozen: autoFrozen,
    ...(refs.contractId ? { contract_id: refs.contractId } : {}),
    ...(refs.demandId ? { demand_id: refs.demandId } : {}),
    ...(refs.protocolId ? { protocol_id: refs.protocolId } : {}),
    ...(evidenceTextRaw ? { evidence_text: maskEvidencePii(evidenceTextRaw).slice(0, 1000) } : {}),
  };
  const timestamp = new Date().toISOString();
  const hash = createHash("sha256")
    .update(`COMPLAINT|${user.id}|${targetUserId}|${category}|${timestamp}`)
    .digest("hex");
  const { data, error } = await svc
    .from("evidence_log")
    .insert({
      protocol_id: refs.protocolId,
      order_id: null,
      event_type: "complaint",
      payload,
      payload_ref: null,
      captured_by: user.id,
      hash,
      prev_hash: "GENESIS",
      created_at: timestamp,
    })
    .select()
    .single();
  if (error || !data) {
    return NextResponse.json({ error: "投诉提交失败，请稍后重试" }, { status: 500 });
  }
  return NextResponse.json({
    ok: true,
    complaintId: (data as { id: string }).id,
    severity,
    autoFrozen,
    verifiedRelation: relation,
  });
});
