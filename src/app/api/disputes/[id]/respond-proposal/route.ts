import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { settleDisputeByRatio } from "@/lib/dispute/proposal-settle";

/**
 * 13A 响应和解：非提议方当事人可接受（原子结算结案）或拒绝（回到平台仲裁）。
 */
export const POST = withAuth(async (req: Request, user, ...rest: unknown[]) => {
  const { id: disputeId } = await (rest[0] as { params: Promise<{ id: string }> }).params;
  const body = (await req.json().catch(() => ({}))) as { action?: unknown };
  const action = body.action === "accept" ? "accept" : body.action === "reject" ? "reject" : null;
  if (!action) {
    return NextResponse.json({ error: "action 须为 accept 或 reject" }, { status: 400 });
  }

  const svc = getServiceClient();
  const { data: dispute } = await svc.from("disputes").select("*").eq("id", disputeId).maybeSingle();
  const d = dispute as Record<string, unknown> | null;
  if (!d?.id) return NextResponse.json({ error: "争议不存在" }, { status: 404 });
  if (String(d.status) !== "OPEN") {
    return NextResponse.json({ error: "该争议已结案", code: "DISPUTE_CLOSED" }, { status: 409 });
  }
  if (d.proposal_status !== "pending") {
    return NextResponse.json({ error: "当前没有待响应的和解方案" }, { status: 409 });
  }
  if (d.proposal_expires_at && Date.parse(String(d.proposal_expires_at)) < Date.now()) {
    await svc.from("disputes").update({ proposal_status: "expired" }).eq("id", disputeId).eq("proposal_status", "pending");
    return NextResponse.json({ error: "该和解方案已过期，可重新提议", code: "PROPOSAL_EXPIRED" }, { status: 409 });
  }
  if (String(d.proposal_by) === user.id) {
    return NextResponse.json({ error: "不能响应自己提出的和解方案" }, { status: 400 });
  }

  const { data: contract } = await svc
    .from("contracts")
    .select("customer_id, provider_id, amount")
    .eq("id", String(d.contract_id))
    .maybeSingle();
  const c = contract as { customer_id?: string; provider_id?: string; amount?: number } | null;
  if (!c?.customer_id || !c?.provider_id) {
    return NextResponse.json({ error: "关联合同不存在" }, { status: 404 });
  }
  if (user.id !== c.customer_id && user.id !== c.provider_id) {
    return NextResponse.json({ error: "仅争议当事双方可响应和解方案" }, { status: 403 });
  }

  if (action === "reject") {
    const { error } = await svc
      .from("disputes")
      .update({ proposal_status: "rejected" })
      .eq("id", disputeId)
      .eq("status", "OPEN")
      .eq("proposal_status", "pending");
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    await svc
      .from("notifications")
      .insert({
        user_id: String(d.proposal_by),
        title: "和解方案被拒绝",
        content: "对方拒绝了您的和解方案，争议将继续走平台仲裁流程。",
        type: "dispute_proposal",
      })
      .then(() => {}, () => {});
    return NextResponse.json({ responded: true, action: "rejected" });
  }

  // 接受 → 原子结算（钱包 + 分账 + 合同 SETTLED + 争议关闭）。
  const ratio = Number(d.proposal_ratio ?? 0);
  try {
    const settled = await settleDisputeByRatio(svc, disputeId, ratio, {
      source: "proposal",
      resolutionNote: `双方和解：按 ${ratio}% 退款结算结案`,
    });
    return NextResponse.json({ responded: true, action: "accepted", ...settled });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    const status = msg.includes("ALREADY_RESOLVED") ? 409 : 500;
    return NextResponse.json({ error: msg }, { status });
  }
});
