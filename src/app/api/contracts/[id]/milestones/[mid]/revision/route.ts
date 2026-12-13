import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { MilestoneRowError, requestRevisionRow } from "@/lib/milestone/rows";
import { checkContentCompliance, COMPLIANCE_MESSAGE } from "@/base/safe/content-compliance";
import { logComplianceHit } from "@/lib/compliance/audit-log";
import { loadComplianceContext } from "@/lib/compliance/context";

/**
 * 模块5 退回整改（Request Revision）：需求方对已交验期填写修改意见 →
 * 该期回待重交并清自动放款倒计时（rows.ts requestRevisionRow 同源实现）。
 */
export const POST = withAuth(async (req, user, ...args: unknown[]) => {
  const params = await (args[0] as { params: Promise<{ id: string; mid: string }> }).params;
  const body = (await req.json().catch(() => ({}))) as { comment?: unknown };
  const comment = typeof body.comment === "string" ? body.comment.trim() : "";
  if (!comment) {
    return NextResponse.json({ error: "请填写具体修改意见" }, { status: 400 });
  }
  const comp = checkContentCompliance(comment, { ...(await loadComplianceContext()), category: "验收整改" });
  if (comp.tier !== "ok") {
    await logComplianceHit({ userId: user.id, source: "milestones.revision", tier: comp.tier, reasons: comp.reasons, text: comment, categoryKey: "验收整改" });
  }
  if (comp.tier === "hard") {
    return NextResponse.json({ error: COMPLIANCE_MESSAGE, code: "COMPLIANCE_BLOCKED" }, { status: 400 });
  }
  void params.id;
  try {
    const r = await requestRevisionRow(getServiceClient(), params.mid, user.id, comment);
    return NextResponse.json({ ok: true, ...r });
  } catch (e) {
    if (e instanceof MilestoneRowError) {
      return NextResponse.json({ error: e.message, code: e.code }, { status: e.status });
    }
    return NextResponse.json({ error: "退回整改失败" }, { status: 500 });
  }
});
