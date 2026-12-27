import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { DEMAND_STATUSES } from "@/lib/demand/state";

/**
 * 模块2 模式 B 选定报价：需求方原子锁单——选中报价置 selected、其余 pending 置 rejected、
 * 需求置 ASSIGNED 并按报价金额生成正式合同；任一步失败全回滚（报价回 pending、需求回 OPEN）。
 */
export const POST = withAuth(async (req, user, ...args: unknown[]) => {
  const { id: demandId } = await (args[0] as { params: Promise<{ id: string }> }).params;
  const body = (await req.json().catch(() => ({}))) as { quoteId?: unknown };
  const quoteId = typeof body.quoteId === "string" ? body.quoteId : "";
  if (!quoteId) return NextResponse.json({ reason: "未指定要选定的报价", code: "QUOTE_ID_REQUIRED" }, { status: 400 });

  const svc = getServiceClient();
  const { data: demandRow } = await svc
    .from("demands")
    .select("id, demander_id, title, description, price, protocol_id, status, account_group_id, is_direct_contract, demand_partner_org_id, supply_partner_org_id")
    .eq("id", demandId)
    .maybeSingle();
  const demand = demandRow as {
    id: string; demander_id: string; title?: string | null; description?: string | null;
    price?: number | null; protocol_id?: string | null; status: string;
    account_group_id?: string | null; is_direct_contract?: boolean | null;
    demand_partner_org_id?: string | null; supply_partner_org_id?: string | null;
  } | null;
  if (!demand) return NextResponse.json({ error: "需求不存在" }, { status: 404 });
  if (demand.demander_id !== user.id) {
    return NextResponse.json({ reason: "只有需求方能选定报价", code: "FORBIDDEN" }, { status: 403 });
  }
  if (!["OPEN", "BOOKED"].includes(demand.status)) {
    return NextResponse.json({ reason: "该单已不可选定报价", code: "DEMAND_NOT_OPEN" }, { status: 409 });
  }

  const { data: quoteRow } = await svc
    .from("demand_quotes")
    .select("id, provider_id, amount, status")
    .eq("id", quoteId)
    .eq("demand_id", demandId)
    .maybeSingle();
  const quote = quoteRow as { id: string; provider_id: string; amount: number; status: string } | null;
  if (!quote || quote.status !== "pending") {
    return NextResponse.json({ reason: "报价不存在或已失效", code: "QUOTE_NOT_PENDING" }, { status: 409 });
  }

  const rollback = async () => {
    await svc.from("demand_quotes").update({ status: "pending" }).eq("demand_id", demandId).eq("status", "selected").then(() => {}, () => {});
    await svc.from("demand_quotes").update({ status: "pending" }).eq("demand_id", demandId).eq("status", "rejected").then(() => {}, () => {});
    await svc
      .from("demands")
      .update({ status: DEMAND_STATUSES.OPEN, matched_provider_id: null, assigned_at: null })
      .eq("id", demandId)
      .eq("status", DEMAND_STATUSES.ASSIGNED)
      .then(() => {}, () => {});
  };

  // 1) 选中报价（CAS pending→selected）
  const { data: selUpd } = await svc
    .from("demand_quotes")
    .update({ status: "selected", updated_at: new Date().toISOString() })
    .eq("id", quoteId)
    .eq("status", "pending")
    .select("id");
  if (!selUpd || (selUpd as unknown[]).length === 0) {
    return NextResponse.json({ reason: "报价已被处理，请刷新后重试", code: "QUOTE_NOT_PENDING" }, { status: 409 });
  }

  // 2) 需求锁单 ASSIGNED（CAS OPEN/BOOKED→ASSIGNED）
  const { data: updDemand } = await svc
    .from("demands")
    .update({
      status: DEMAND_STATUSES.ASSIGNED,
      matched_provider_id: quote.provider_id,
      assigned_at: new Date().toISOString(),
    })
    .eq("id", demandId)
    .in("status", [DEMAND_STATUSES.OPEN, DEMAND_STATUSES.BOOKED])
    .select("id");
  if (!updDemand || (updDemand as unknown[]).length === 0) {
    await rollback();
    return NextResponse.json({ reason: "该单已被接走，选定失败", code: "DEMAND_TAKEN" }, { status: 409 });
  }

  // 模块5：回填协议行服务方（同 assign 口径，服务方 RLS 读协议行所需）
  if (demand.protocol_id) {
    await svc
      .from("protocols")
      .update({ provider_id: quote.provider_id })
      .eq("id", demand.protocol_id)
      .then(() => {}, () => {});
  }

  // 3) 其余待选报价全部拒绝
  await svc
    .from("demand_quotes")
    .update({ status: "rejected", updated_at: new Date().toISOString() })
    .eq("demand_id", demandId)
    .eq("status", "pending")
    .then(() => {}, () => {});

  // 4) 按报价金额生成正式合同
  let contractId: string | null = null;
  try {
    const { createContractForDemand } = await import("@/lib/contract/create-from-demand");
    const created = await createContractForDemand(
      demand as Parameters<typeof createContractForDemand>[0],
      quote.provider_id,
      { amountYuanOverride: Number(quote.amount), sourceMode: "B_SELECTED_QUOTE" },
    );
    contractId = created.contractId;
  } catch (e) {
    console.error("[select-quote] contract creation failed, rolling back:", e);
    await rollback();
    return NextResponse.json({ error: "合同创建失败，请稍后重试", code: "CONTRACT_CREATE_FAILED" }, { status: 500 });
  }

  // 5) 通知：中选者与未中选者
  const notes: Array<{ user_id: string; title: string; content: string; type: string }> = [
    {
      user_id: quote.provider_id,
      title: "您的报价已被选中",
      content: `需求「${demand.title ?? "订单"}」的买家选定了您的报价（¥${Number(quote.amount).toFixed(2)}），请前往合同页确认履约。`,
      type: "order",
    },
  ];
  try {
    const { data: rejected } = await svc
      .from("demand_quotes")
      .select("provider_id")
      .eq("demand_id", demandId)
      .eq("status", "rejected");
    for (const r of (rejected ?? []) as Array<{ provider_id: string }>) {
      notes.push({
        user_id: r.provider_id,
        title: "报价未被选中",
        content: `需求「${demand.title ?? "订单"}」已选定其他服务方，您的报价已自动关闭，感谢参与。`,
        type: "order",
      });
    }
  } catch {
    /* 通知失败不影响选定结论 */
  }
  await svc.from("notifications").insert(notes).then(() => {}, () => {});

  return NextResponse.json({ success: true, contractId, quoteId });
});
