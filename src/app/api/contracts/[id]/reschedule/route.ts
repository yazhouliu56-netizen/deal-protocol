import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { canRequestReschedule, type RescheduleRequest } from "@/lib/contract/reschedule";
import { checkContentCompliance, COMPLIANCE_MESSAGE } from "@/base/safe/content-compliance";
import { loadComplianceContext } from "@/lib/compliance/context";
import { logComplianceHit } from "@/lib/compliance/audit-log";

/**
 * 批12 发起行前改期申请（仅合同当事双方）：HELD + 开工前 + 改期 <2 次 + 无待处理申请。
 * 申请原因走三级合规；落 reschedule_request 并通知对方 + IM 系统气泡。
 */
export const POST = withAuth(async (req, user, ...args) => {
  const contractId = (await (args[0] as { params: Promise<{ id: string }> }).params).id;
  const body = (await req.json().catch(() => ({}))) as { newStartsAt?: unknown; reason?: unknown };
  const newStartsAt = typeof body.newStartsAt === "string" ? body.newStartsAt : "";
  const reason = typeof body.reason === "string" ? body.reason.trim().slice(0, 300) : "";
  const newMs = Date.parse(newStartsAt);
  if (!newStartsAt || !Number.isFinite(newMs)) {
    return NextResponse.json({ error: "新约定时间不合法" }, { status: 400 });
  }
  if (!reason) {
    return NextResponse.json({ error: "请填写改期原因（方便对方理解）" }, { status: 400 });
  }
  const comp = checkContentCompliance(reason, { ...(await loadComplianceContext()), category: "改期原因" });
  if (comp.tier !== "ok") {
    await logComplianceHit({ userId: user.id, source: "contracts.reschedule", tier: comp.tier, reasons: comp.reasons, text: reason, categoryKey: "改期原因" });
  }
  if (comp.tier === "hard") {
    return NextResponse.json({ error: COMPLIANCE_MESSAGE, code: "COMPLIANCE_BLOCKED" }, { status: 400 });
  }

  const svc = getServiceClient();
  const { data: contract } = await svc
    .from("contracts")
    .select("id, customer_id, provider_id, fund_status, service_stage, reschedule_count, reschedule_request")
    .eq("id", contractId)
    .maybeSingle();
  const c = contract as {
    customer_id?: string; provider_id?: string; fund_status?: string | null;
    service_stage?: number | null; reschedule_count?: number | null; reschedule_request?: unknown;
  } | null;
  if (!c) return NextResponse.json({ error: "合同不存在" }, { status: 404 });
  if (c.customer_id !== user.id && c.provider_id !== user.id) {
    return NextResponse.json({ error: "仅合同当事双方可发起改期" }, { status: 403 });
  }
  const gate = canRequestReschedule(c);
  if (!gate.ok) return NextResponse.json({ error: gate.reason, code: gate.code }, { status: 409 });

  const request: RescheduleRequest = {
    requestedBy: user.id,
    newStartsAt: new Date(newMs).toISOString(),
    reason,
    requestedAt: new Date().toISOString(),
    status: "pending",
  };
  const { data: updated } = await svc
    .from("contracts")
    .update({ reschedule_request: request })
    .eq("id", contractId)
    .eq("reschedule_count", c.reschedule_count ?? 0)
    .select("id");
  if (!updated || (updated as unknown[]).length === 0) {
    return NextResponse.json({ error: "改期申请状态已变更，请刷新后重试" }, { status: 409 });
  }

  const otherId = c.customer_id === user.id ? c.provider_id : c.customer_id;
  if (otherId) {
    await svc.from("notifications").insert({
      user_id: otherId,
      title: "📅 对方申请改期",
      content: `对方申请将约定时间改到 ${new Date(newMs).toLocaleString("zh-CN", { hour12: false })}（原因：${reason.slice(0, 80)}），请在合同页确认。`,
      type: "order",
      link_url: `/workspace/contracts/${contractId}`,
      metadata: { contractId, category: "order", reschedule: true },
    }).then(() => {}, () => {});
  }
  try {
    const { writeSystemEvent } = await import("@/lib/chat/system-event");
    await writeSystemEvent(contractId, `📅 已发起改期申请：改为 ${new Date(newMs).toLocaleString("zh-CN", { hour12: false })}（${reason.slice(0, 60)}），等待对方确认。`, svc);
  } catch { /* 气泡失败不阻断申请结论 */ }
  return NextResponse.json({ ok: true, request });
});
