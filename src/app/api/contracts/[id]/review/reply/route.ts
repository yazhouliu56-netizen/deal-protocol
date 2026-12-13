import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { checkContentCompliance, COMPLIANCE_MESSAGE } from "@/base/safe/content-compliance";
import { logComplianceHit } from "@/lib/compliance/audit-log";
import { loadComplianceContext } from "@/lib/compliance/context";
import { revealContractReviews } from "@/lib/review/reveal";

/**
 * 模块7 被评方公开回复：评价揭晓后，被评方对写给自己的评价限回复 1 次
 * （三级合规过滤后落库，合同页与公开名片同步展示）。
 * POST /api/contracts/[id]/review/reply { reply }
 */
export const POST = withAuth(async (req: Request, user, ...args: unknown[]) => {
  const { id: contractId } = await (args[0] as { params: Promise<{ id: string }> }).params;
  const body = (await req.json().catch(() => ({}))) as { reply?: unknown };
  const reply = typeof body.reply === "string" ? body.reply.trim().slice(0, 500) : "";
  if (!reply) {
    return NextResponse.json({ error: "请填写回复内容" }, { status: 400 });
  }
  const comp = checkContentCompliance(reply, await loadComplianceContext());
  if (comp.tier !== "ok") {
    await logComplianceHit({ userId: user.id, source: "contracts.review_reply", tier: comp.tier, reasons: comp.reasons, text: reply, categoryKey: contractId });
  }
  if (comp.tier === "hard") {
    return NextResponse.json({ error: COMPLIANCE_MESSAGE, code: "COMPLIANCE_BLOCKED" }, { status: 400 });
  }

  const svc = getServiceClient();
  // 先惰性揭晓，确保回复的是已揭晓评价
  const rows = await revealContractReviews(svc, contractId);
  const target = rows.find((r) => r.reviewee_id === user.id && r.blind_state === "revealed");
  if (!target) {
    return NextResponse.json({ error: "尚无已揭晓的对方评价可回复" }, { status: 409 });
  }
  if (target.reviewee_reply) {
    return NextResponse.json({ error: "您已回复过这条评价（限 1 次）" }, { status: 409 });
  }
  const { error } = await svc
    .from("order_reviews")
    .update({ reviewee_reply: reply, replied_at: new Date().toISOString() })
    .eq("id", target.id)
    .is("reviewee_reply", null);
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
  return NextResponse.json({ ok: true, reviewId: target.id });
});
