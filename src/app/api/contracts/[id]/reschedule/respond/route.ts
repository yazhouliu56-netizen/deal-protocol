import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { parseRescheduleRequest } from "@/lib/contract/reschedule";

/**
 * 批12 响应改期申请（仅非发起方当事人）：
 * - agree：原子刷新 terms.startsAt、重生成折叠法律全文、reschedule_count+1、免违约金；
 * - reject：保持原约定时间不变，仅标记申请已拒绝。
 */
export const POST = withAuth(async (req, user, ...args) => {
  const contractId = (await (args[0] as { params: Promise<{ id: string }> }).params).id;
  const body = (await req.json().catch(() => ({}))) as { action?: unknown };
  const action = body.action;
  if (action !== "agree" && action !== "reject") {
    return NextResponse.json({ error: "action 仅支持 agree/reject" }, { status: 400 });
  }
  const svc = getServiceClient();
  const { data: contract } = await svc
    .from("contracts")
    .select("id, customer_id, provider_id, fund_status, service_stage, reschedule_count, reschedule_request, terms, demand_id")
    .eq("id", contractId)
    .maybeSingle();
  const c = contract as {
    customer_id?: string; provider_id?: string; fund_status?: string | null;
    service_stage?: number | null; reschedule_count?: number | null;
    reschedule_request?: unknown; terms?: string | null; demand_id?: string | null;
  } | null;
  if (!c) return NextResponse.json({ error: "合同不存在" }, { status: 404 });
  if (c.customer_id !== user.id && c.provider_id !== user.id) {
    return NextResponse.json({ error: "仅合同当事双方可响应改期" }, { status: 403 });
  }
  const pending = parseRescheduleRequest(c.reschedule_request);
  if (!pending || pending.status !== "pending") {
    return NextResponse.json({ error: "当前没有待处理的改期申请" }, { status: 409 });
  }
  if (pending.requestedBy === user.id) {
    return NextResponse.json({ error: "不能响应自己发起的改期申请" }, { status: 403 });
  }
  if (c.fund_status !== "HELD" || (c.service_stage ?? 0) > 1) {
    return NextResponse.json({ error: "合同已开工或状态变更，改期申请失效" }, { status: 409 });
  }

  const nowIso = new Date().toISOString();
  const responded = { ...pending, status: action === "agree" ? "agreed" as const : "rejected" as const, respondedBy: user.id, respondedAt: nowIso };

  if (action === "reject") {
    const { data: flipped } = await svc
      .from("contracts")
      .update({ reschedule_request: responded })
      .eq("id", contractId)
      .eq("reschedule_count", c.reschedule_count ?? 0)
      .select("id");
    if (!flipped || (flipped as unknown[]).length === 0) {
      return NextResponse.json({ error: "申请状态已变更，请刷新后重试" }, { status: 409 });
    }
    await notifyRequester(svc, c, contractId, pending, "已拒绝改期，保持原约定时间不变。");
    try {
      const { writeSystemEvent } = await import("@/lib/chat/system-event");
      await writeSystemEvent(contractId, "📅 改期申请已被拒绝，保持原约定时间不变。", svc);
    } catch { /* 气泡失败不阻断结论 */ }
    return NextResponse.json({ ok: true, status: "rejected" });
  }

  // agree：刷新条款时间 + 重生成全文 + 计数（单次原子更新）
  let termsObj: Record<string, unknown> = {};
  try { termsObj = c.terms ? (JSON.parse(c.terms) as Record<string, unknown>) : {}; } catch { termsObj = {}; }
  const oldStartsAt = typeof termsObj.startsAt === "string" ? termsObj.startsAt : null;
  termsObj.startsAt = pending.newStartsAt;
  let description: string | undefined;
  if (c.demand_id) {
    const { data: dem } = await svc.from("demands").select("description").eq("id", c.demand_id).maybeSingle();
    description = (dem as { description?: string | null } | null)?.description ?? undefined;
  }
  let markdown: string | undefined;
  try {
    const { buildContractMarkdownFromTerms } = await import("@/lib/contract-builder");
    markdown = buildContractMarkdownFromTerms(termsObj as never, description);
  } catch { /* 全文重生成失败时至少时间与条款已更新 */ }
  const { data: flipped } = await svc
    .from("contracts")
    .update({
      terms: JSON.stringify(termsObj),
      ...(markdown ? { contract_doc_markdown: markdown } : {}),
      reschedule_request: responded,
      reschedule_count: (c.reschedule_count ?? 0) + 1,
    })
    .eq("id", contractId)
    .eq("reschedule_count", c.reschedule_count ?? 0)
    .select("id");
  if (!flipped || (flipped as unknown[]).length === 0) {
    return NextResponse.json({ error: "改期状态已变更，请刷新后重试" }, { status: 409 });
  }
  // 同步需求行开始时间（有时段列时）
  if (c.demand_id) {
    await svc.from("demands").update({ timeslot_start: pending.newStartsAt }).eq("id", c.demand_id).then(() => {}, () => {});
  }
  await notifyRequester(svc, c, contractId, pending, `已同意改期：新约定时间 ${new Date(pending.newStartsAt).toLocaleString("zh-CN", { hour12: false })}，免违约金。`);
  try {
    const { writeSystemEvent } = await import("@/lib/chat/system-event");
    await writeSystemEvent(
      contractId,
      `📅 改期已确认：${oldStartsAt ? new Date(oldStartsAt).toLocaleString("zh-CN", { hour12: false }) : "原时间"} → ${new Date(pending.newStartsAt).toLocaleString("zh-CN", { hour12: false })}，免违约金。`,
      svc,
    );
  } catch { /* 气泡失败不阻断结论 */ }
  return NextResponse.json({ ok: true, status: "agreed", newStartsAt: pending.newStartsAt });
});

async function notifyRequester(
  svc: ReturnType<typeof getServiceClient>,
  c: { customer_id?: string; provider_id?: string },
  contractId: string,
  pending: { requestedBy: string },
  content: string,
): Promise<void> {
  await svc.from("notifications").insert({
    user_id: pending.requestedBy,
    title: "📅 改期申请已响应",
    content,
    type: "order",
    link_url: `/workspace/contracts/${contractId}`,
    metadata: { contractId, category: "order", reschedule: true },
  }).then(() => {}, () => {});
  void c;
}
