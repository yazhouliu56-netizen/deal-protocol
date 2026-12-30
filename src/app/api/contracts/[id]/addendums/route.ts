import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { checkRateLimit, rateLimitResponse } from "@/lib/rate-limit";
import { checkContentCompliance, COMPLIANCE_MESSAGE } from "@/base/safe/content-compliance";
import { loadComplianceContext } from "@/lib/compliance/context";
import { AddendumError, createAddendum } from "@/lib/contract/addendums";
import { resolveProxyPayEligibility } from "@/lib/household/proxy-pay";

/**
 * 批19B 合同增项单：
 * - POST 发起（仅 HELD 合同服务方，费用明细≥1 张故障照；深链通知+系统气泡由服务层落）；
 * - GET 当事双方读本单增项列表（合同页卡片渲染源；非当事方 403）。
 */
export const POST = withAuth(async (req: Request, user, ...args: unknown[]) => {
  const lim = checkRateLimit(`contract-addendum:${user.id}`, { windowMs: 60_000, maxRequests: 20 });
  if (!lim.allowed) return rateLimitResponse(lim.resetAt);
  const { id: contractId } = await (args[0] as { params: Promise<{ id: string }> }).params;
  const body = (await req.json().catch(() => ({}))) as {
    extraLaborYuan?: unknown;
    extraMaterialYuan?: unknown;
    reason?: unknown;
    damagePhotos?: unknown;
    receiptPhotos?: unknown;
  };
  const reason = typeof body.reason === "string" ? body.reason : "";
  if (reason) {
    const comp = checkContentCompliance(reason, await loadComplianceContext());
    if (comp.tier === "hard") {
      return NextResponse.json({ error: COMPLIANCE_MESSAGE, code: "COMPLIANCE_BLOCKED" }, { status: 400 });
    }
  }
  try {
    const result = await createAddendum(getServiceClient(), contractId, user.id, {
      extraLaborYuan: Number(body.extraLaborYuan ?? 0),
      extraMaterialYuan: Number(body.extraMaterialYuan ?? 0),
      reason,
      damagePhotos: body.damagePhotos,
      receiptPhotos: body.receiptPhotos,
    });
    return NextResponse.json({ success: true, ...result });
  } catch (e) {
    if (e instanceof AddendumError) return NextResponse.json({ error: e.message, code: e.code }, { status: e.status });
    return NextResponse.json({ error: e instanceof Error ? e.message : "增项发起失败" }, { status: 500 });
  }
});

export const GET = withAuth(async (_req: Request, user, ...args: unknown[]) => {
  const { id: contractId } = await (args[0] as { params: Promise<{ id: string }> }).params;
  const svc = getServiceClient();
  const { data: contract } = await svc.from("contracts").select("id, customer_id, provider_id, account_group_id, fund_status, negotiation_status").eq("id", contractId).maybeSingle();
  const c = contract as { id: string; customer_id?: string | null; provider_id?: string | null; account_group_id?: string | null; fund_status?: string | null; negotiation_status?: string | null } | null;
  if (!c) return NextResponse.json({ error: "合同不存在" }, { status: 404 });
  if (c.customer_id !== user.id && c.provider_id !== user.id) {
    // 家庭代付人（户主/payer_admin）只读增项列表以便代付 accepted_unpaid；其余非当事方 403。
    const ev = await resolveProxyPayEligibility(svc, {
      actorId: user.id,
      customerId: c.customer_id ?? null,
      accountGroupId: c.account_group_id ?? null,
      fundStatus: c.fund_status ?? null,
      negotiationStatus: c.negotiation_status ?? null,
      payableFundStatuses: ["HELD"],
    });
    if (!ev.eligible) {
      return NextResponse.json({ error: "仅合同当事双方可查看增项" }, { status: 403 });
    }
  }
  const { data } = await svc
    .from("contract_addendums")
    .select("id, requested_by, extra_labor_yuan, extra_material_yuan, total_extra_yuan, inspection_fee_yuan, reason, damage_photos, receipt_photos, ai_price_check, status, created_at, resolved_at")
    .eq("contract_id", contractId)
    .order("created_at", { ascending: false })
    .limit(20);
  return NextResponse.json({ addendums: data ?? [] });
});
