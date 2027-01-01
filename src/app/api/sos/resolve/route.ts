import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { appendEvidence } from "@/modules/m11-evidence-log/evidence-chain";
import { isAdminProfile } from "@/lib/role";

/**
 * 模块5 SOS 解除（误报恢复）：触发方本人确认安全后自助解除，或管理员审核解除。
 * 恢复协议状态（disputed→pending_confirm）、恢复服务方在线、落 sos_resolved 审计并通知对方。
 */
export const POST = withAuth(async (req, user) => {
  const body = (await req.json().catch(() => ({}))) as { protocolId?: unknown };
  const protocolId = typeof body.protocolId === "string" ? body.protocolId : "";
  if (!protocolId) return NextResponse.json({ error: "缺少 protocolId" }, { status: 400 });
  const svc = getServiceClient();

  const { data: proto } = await svc
    .from("protocols")
    .select("id, demander_id, provider_id, status")
    .eq("id", protocolId)
    .maybeSingle();
  const p0 = proto as { demander_id?: string | null; provider_id?: string | null; status?: string | null } | null;
  if (!p0) return NextResponse.json({ error: "协议不存在" }, { status: 404 });
  // 服务方身份以需求行 matched_provider_id 为准（protocols.provider_id 建约不写恒空）
  const { data: demRow } = await svc
    .from("demands")
    .select("demander_id, matched_provider_id")
    .eq("protocol_id", protocolId)
    .maybeSingle();
  const d0 = demRow as { demander_id?: string | null; matched_provider_id?: string | null } | null;
  const p = {
    demander_id: p0.demander_id ?? d0?.demander_id ?? null,
    provider_id: p0.provider_id ?? d0?.matched_provider_id ?? null,
    status: p0.status,
  };

  const { data: prof } = await svc.from("profiles").select("role, roles").eq("id", user.id).maybeSingle();
  const admin = isAdminProfile(prof as { role?: string; roles?: unknown } | null);
  const isParty = p.demander_id === user.id || p.provider_id === user.id;
  if (!isParty && !admin) {
    return NextResponse.json({ error: "仅触发方本人或管理员可解除警报" }, { status: 403 });
  }

  // 最近一次 SOS 触发方核对（非管理员必须本人）
  const { data: evRows } = await svc
    .from("evidence_log")
    .select("payload")
    .eq("protocol_id", protocolId)
    .eq("event_type", "sos")
    .order("created_at", { ascending: false })
    .limit(1);
  const triggeredBy = ((evRows ?? [])[0] as { payload?: Record<string, unknown> } | undefined)?.payload?.triggered_by;
  if (!admin && typeof triggeredBy === "string" && triggeredBy !== user.id) {
    return NextResponse.json({ error: "仅最初触发警报的本人可自助解除" }, { status: 403 });
  }

  await svc.from("protocols").update({ status: "pending_confirm" }).eq("id", protocolId).eq("status", "disputed");
  // 第3A刀防绕过：存在未决高危投诉先封（auto_frozen 且无 admin_verdict 结案）时，SOS 解除照常但拒绝恢复在线。
  let onlineRestored = false;
  let freezeReason: string | undefined;
  if (p.provider_id) {
    let hasPendingFrozen = false;
    try {
      const [{ data: complaintRows }, { data: verdictRows }] = await Promise.all([
        svc.from("evidence_log").select("id, payload").eq("event_type", "complaint"),
        svc.from("evidence_log").select("payload").eq("event_type", "admin_verdict"),
      ]);
      const closedIds = new Set(
        ((verdictRows ?? []) as Array<{ payload?: Record<string, unknown> }>).flatMap((r) =>
          typeof r.payload?.complaint_id === "string" ? [r.payload.complaint_id] : [],
        ),
      );
      hasPendingFrozen = ((complaintRows ?? []) as Array<{ id?: string; payload?: Record<string, unknown> }>).some(
        (r) =>
          r.payload?.target_user_id === p.provider_id &&
          r.payload?.severity === "high" &&
          r.payload?.auto_frozen === true &&
          !(r.id && closedIds.has(r.id)),
      );
    } catch {
      /* 查验异常按无未决处理，保持原恢复行为（可用性优先） */
    }
    if (hasPendingFrozen) {
      freezeReason = "该账号存在未决的高危安全投诉，复核结案前暂停恢复接单";
    } else {
      // 第 5 批双在线统一：解除后双表同置在线并刷新心跳（档案/pc/RPC 三口径一致复活）
      await svc.from("provider_categories").update({ is_online: true }).eq("user_id", p.provider_id);
      await svc.from("profiles").update({ is_online: true, last_seen_at: new Date().toISOString() }).eq("id", p.provider_id);
      onlineRestored = true;
    }
  }
  await appendEvidence({
    protocolId,
    eventType: "sos_resolved",
    payload: { resolved_by: user.id, by_admin: admin, was_triggered_by: typeof triggeredBy === "string" ? triggeredBy : null },
    capturedBy: user.id,
  }).catch(() => null);

  const otherId = user.id === p.demander_id ? p.provider_id : p.demander_id;
  if (otherId && otherId !== user.id) {
    await svc
      .from("notifications")
      .insert({
        user_id: otherId,
        title: "SOS 警报已解除",
        content: "对方已确认安全并解除 SOS 警报，订单流转恢复，请继续按协议履约。",
        type: "order",
        link_url: "/workspace/disputes",
        metadata: { category: "security" },
      })
      .then(() => {}, () => {});
  }

  return NextResponse.json({
    ok: true,
    resolvedBy: user.id,
    byAdmin: admin,
    onlineRestored,
    ...(freezeReason ? { freezeReason } : {}),
  });
});
