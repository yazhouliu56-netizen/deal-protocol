import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { openDisputeForContract } from "@/lib/dispute/open-dispute";

/**
 * 批13 正规争议创建端点（承接原 PATCH /api/orders/[id] 的 open_dispute 活体逻辑）：
 * 金额分级通道 + AI 小法官参考比例 + disputes 建单 + 对方深链通知（content 列，已修复 P0 静默丢失），
 * contracts 以 dispute_status CAS 落 OPEN 并清自动完成时钟。仅合同当事双方可发起。
 */
export const POST = withAuth(async (req, user, ...args) => {
  const contractId = (await (args[0] as { params: Promise<{ id: string }> }).params).id;
  const body = (await req.json().catch(() => ({}))) as {
    action?: unknown; reason?: unknown; evidence?: unknown;
  };
  const action = typeof body.action === "string" && body.action ? body.action : "open_dispute";
  if (!["open_dispute", "open_dispute_after_complete", "report_no_show"].includes(action)) {
    return NextResponse.json({ error: "action 仅支持 open_dispute / open_dispute_after_complete / report_no_show" }, { status: 400 });
  }
  const reason = typeof body.reason === "string" ? body.reason.slice(0, 500) : null;

  const svc = getServiceClient();
  const { data: contract } = await svc
    .from("contracts")
    .select("id, customer_id, provider_id, protocol_id, amount, dispute_status, fund_status")
    .eq("id", contractId)
    .maybeSingle();
  const c = contract as {
    customer_id?: string; provider_id?: string; protocol_id?: string | null;
    amount?: number | null; dispute_status?: string | null; fund_status?: string | null;
  } | null;
  if (!c) return NextResponse.json({ error: "合同不存在" }, { status: 404 });
  if (c.customer_id !== user.id && c.provider_id !== user.id) {
    return NextResponse.json({ error: "仅合同当事双方可发起争议" }, { status: 403 });
  }
  if (c.dispute_status === "OPEN") {
    return NextResponse.json({ error: "该合同已有进行中的争议", code: "DISPUTE_ALREADY_OPEN" }, { status: 409 });
  }

  const opened = await openDisputeForContract(svc, {
    contract: {
      id: contractId,
      customer_id: String(c.customer_id ?? ""),
      provider_id: String(c.provider_id ?? ""),
      protocol_id: c.protocol_id ?? null,
      amount: c.amount ?? null,
    },
    userId: user.id,
    action,
    reason,
    evidence: body.evidence ?? null,
  });
  if (!opened.ok) return NextResponse.json({ error: "创建争议失败" }, { status: 500 });

  // CAS 落状态：dispute_status 仍为原值才写入（并发双开只成一个；null 走 IS）
  let cas = svc.from("contracts").update(opened.updates).eq("id", contractId);
  cas = c.dispute_status == null ? cas.is("dispute_status", null) : cas.eq("dispute_status", c.dispute_status);
  const { data: flipped, error: casError } = await cas.select("id");
  if (casError || !flipped || (flipped as unknown[]).length === 0) {
    return NextResponse.json({ error: "争议状态已变更，请刷新后重试", code: "DISPUTE_STATE_CONFLICT" }, { status: 409 });
  }

  return NextResponse.json({
    ok: true,
    disputeStatus: "OPEN",
    channel: opened.channel,
    aiSuggestedRatio: opened.aiSuggestedRatio,
  });
});
