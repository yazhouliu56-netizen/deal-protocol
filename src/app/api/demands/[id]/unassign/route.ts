import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { appendEvidence } from "@/modules/m11-evidence-log/evidence-chain";
import { updateCredit } from "@/modules/m07-credit/credit-engine";

/**
 * 模块3 服务方待付款撤单闭环：合同未付款托管（PENDING_HELD）且未出发前可撤回接单。
 * 原子序：先作废未付合同（CAS）→ 释放需求回 OPEN（CAS：ASSIGNED/BOOKED）→ 失败回滚合同状态；
 * 记信用 violation 一次、通知需求方并入 IM 系统气泡，绝不留幽灵合同。
 * DEPARTED+ 不可退（必须履约或走纠纷）；已托管（HELD）不可退。
 */
export const POST = withAuth(async (req, user, ...args) => {
  const { id } = await (args[0] as { params: Promise<{ id: string }> }).params;
  const svc = getServiceClient();

  const { data: demand } = await svc
    .from("demands")
    .select("id, status, matched_provider_id, demander_id, title")
    .eq("id", id)
    .single();
  const d = demand as {
    id: string; status: string; matched_provider_id: string | null;
    demander_id?: string | null; title?: string | null;
  } | null;
  if (!d) return NextResponse.json({ error: "需求不存在" }, { status: 404 });
  if (d.matched_provider_id !== user.id) {
    return NextResponse.json({ error: "仅接单师傅可撤回接单" }, { status: 403 });
  }
  if (d.status !== "ASSIGNED" && d.status !== "BOOKED") {
    return NextResponse.json(
      { error: "ORDER_UNASSIGN_NOT_ALLOWED", message: "已出发或已托管不可撤单（请履约或走纠纷）" },
      { status: 409 },
    );
  }

  // 1) 作废该单未付合同（若有）
  const { data: contractRow } = await svc
    .from("contracts")
    .select("id, fund_status")
    .eq("demand_id", id)
    .eq("provider_id", user.id)
    .eq("fund_status", "PENDING_HELD")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  const contract = contractRow as { id: string } | null;
  let contractVoided = false;
  if (contract) {
    const { data: voided } = await svc
      .from("contracts")
      .update({ fund_status: "CANCELLED", negotiation_status: "VOIDED", terms_diff: [] })
      .eq("id", contract.id)
      .eq("fund_status", "PENDING_HELD")
      .select("id");
    contractVoided = !!voided && (voided as unknown[]).length > 0;
    if (!contractVoided) {
      return NextResponse.json({ error: "合同状态已变更，撤单失败" , code: "CONTRACT_STATE_CHANGED" }, { status: 409 });
    }
  }

  // 2) 释放需求回 OPEN（CAS）
  const { data: released, error } = await svc
    .from("demands")
    .update({ status: "OPEN", matched_provider_id: null, estimated_arrival_min: null, assigned_at: null })
    .eq("id", id)
    .in("status", ["ASSIGNED", "BOOKED"])
    .eq("matched_provider_id", user.id)
    .select("id");
  if (error || !released || (released as unknown[]).length === 0) {
    // 回滚合同作废，避免幽灵状态
    if (contractVoided && contract) {
      await svc
        .from("contracts")
        .update({ fund_status: "PENDING_HELD", negotiation_status: "DRAFT" })
        .eq("id", contract.id)
        .then(() => {}, () => {});
    }
    return NextResponse.json({ error: "撤单失败，订单状态已变更", code: "DEMAND_STATE_CHANGED" }, { status: 409 });
  }

  // 3) 信用代价：violation 一次（月度累计进 checkCancelPenalty 限单）
  try {
    const ev = await appendEvidence({
      protocolId: "",
      eventType: "provider_unassign",
      payload: { demand_id: id, provider_id: user.id },
      capturedBy: user.id,
    });
    if (ev) {
      await updateCredit({ userId: user.id, eventType: "violation", evidenceId: ev.id, description: `接单后撤单: 需求 ${id}` });
    }
  } catch (e) {
    console.warn("[demands/unassign] credit penalty skipped:", e instanceof Error ? e.message : e);
  }

  // 批19C 安抚券：服务方待付撤单 → 买家自动得 ¥10 service_recovery 券（幂等、平台贴补）
  if (d.demander_id) {
    try {
      const { grantVoucher } = await import("@/lib/membership/service")
      await grantVoucher(svc, d.demander_id, "service_recovery", `unassign:${id}`, { peerId: user.id })
    } catch { /* 安抚券失败不回滚撤单 */ }
  }

  // 4) 通知需求方 + IM 系统气泡
  if (d.demander_id) {
    await svc
      .from("notifications")
      .insert({
        user_id: d.demander_id,
        title: "服务方撤回接单",
        content: `「${d.title ?? "订单"}」的服务方已撤回接单，需求已退回大厅重新匹配。`,
        type: "order",
      })
      .then(() => {}, () => {});
  }
  if (contract) {
    try {
      const { writeSystemEvent } = await import("@/lib/chat/system-event");
      await writeSystemEvent(contract.id, "服务方已撤回接单，本协议作废，需求已退回大厅重新匹配。", svc);
    } catch {
      /* 气泡失败不影响撤单结论 */
    }
  }

  return NextResponse.json({ success: true, contractVoided });
});
