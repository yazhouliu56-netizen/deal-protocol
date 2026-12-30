import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { resolveProxyPayEligibility } from "@/lib/household/proxy-pay";

/**
 * 第 2 刀家庭代付资格预读（只读不付款）：合同页横幅据此决定是否展示「替家人托管付款」。
 * 本人（customer_id）回 eligible=false/reason=SELF_PAY（横幅自隐，走既有本人付款按钮）；
 * 合同不存在回 404。真实拦截以 POST /api/payment/create 服务端判定为准（本端点只读无副作用）。
 */
export const GET = withAuth(async (req, user, ...args) => {
  const contractId = (await (args[0] as { params: Promise<{ id: string }> }).params).id;
  const addendumId = new URL(req.url).searchParams.get("addendumId")?.trim() || null;
  const svc = getServiceClient();
  const { data: contract } = await svc
    .from("contracts")
    .select("id, customer_id, account_group_id, fund_status, negotiation_status, amount")
    .eq("id", contractId)
    .maybeSingle();
  const c = contract as {
    customer_id?: string | null; account_group_id?: string | null;
    fund_status?: string | null; negotiation_status?: string | null; amount?: number | null;
  } | null;
  if (!c) return NextResponse.json({ error: "合同不存在" }, { status: 404 });
  // 增项补款模式（?addendumId=）：合同已 HELD，按增项单 accepted_unpaid 与库内增项额判定/回显。
  if (addendumId) {
    const { data: add } = await svc
      .from("contract_addendums")
      .select("id, status, total_extra_yuan")
      .eq("id", addendumId)
      .eq("contract_id", contractId)
      .maybeSingle();
    const a = add as { status?: string; total_extra_yuan?: number | null } | null;
    if (!a) return NextResponse.json({ error: "增项单不存在", code: "ADDENDUM_NOT_FOUND" }, { status: 404 });
    const ev = await resolveProxyPayEligibility(svc, {
      actorId: user.id,
      customerId: c.customer_id ?? null,
      accountGroupId: c.account_group_id ?? null,
      fundStatus: c.fund_status ?? null,
      negotiationStatus: c.negotiation_status ?? null,
      payableFundStatuses: ["HELD"],
    });
    const unpaid = a.status === "accepted_unpaid";
    return NextResponse.json({
      eligible: ev.eligible && unpaid,
      reason: !unpaid ? "NOT_UNPAID" : ev.reason,
      groupId: ev.groupId,
      amount: typeof a.total_extra_yuan === "number" ? a.total_extra_yuan : null,
      addendumId,
      addendumStatus: a.status ?? null,
      fundStatus: c.fund_status ?? null,
    });
  }
  const ev = await resolveProxyPayEligibility(svc, {
    actorId: user.id,
    customerId: c.customer_id ?? null,
    accountGroupId: c.account_group_id ?? null,
    fundStatus: c.fund_status ?? null,
    negotiationStatus: c.negotiation_status ?? null,
  });
  return NextResponse.json({
    eligible: ev.eligible,
    reason: ev.reason,
    groupId: ev.groupId,
    amount: typeof c.amount === "number" ? c.amount : null,
    fundStatus: c.fund_status ?? null,
  });
});
