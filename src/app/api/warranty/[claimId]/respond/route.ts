import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { checkRateLimitDb } from "@/lib/rate-limit";
import { checkContentCompliance, COMPLIANCE_MESSAGE } from "@/base/safe/content-compliance";
import { loadComplianceContext } from "@/lib/compliance/context";
import { logComplianceHit } from "@/lib/compliance/audit-log";
import { respondToClaim, type WarrantyRespondAction } from "@/lib/warranty/service";

/** 批17B 服务方响应返修单：accept / reject_unjustified / dispute_scope（申辩带图免盲扣）。 */
export const POST = withAuth(async (req, user, ...args) => {
  const claimId = (await (args[0] as { params: Promise<{ claimId: string }> }).params).claimId;
  const rl = await checkRateLimitDb(`warranty-respond:${user.id}`, { windowMs: 3600_000, maxRequests: 20 });
  if (!rl.allowed) return NextResponse.json({ error: "操作过于频繁，请稍后再试" }, { status: 429 });

  const body = (await req.json().catch(() => ({}))) as {
    action?: unknown;
    reason?: unknown;
    evidencePhotos?: unknown;
  };
  const action = body.action as WarrantyRespondAction;
  if (action !== "accept" && action !== "reject_unjustified" && action !== "dispute_scope") {
    return NextResponse.json({ error: "无效的响应动作" }, { status: 400 });
  }
  const reason = typeof body.reason === "string" ? body.reason.trim().slice(0, 500) : "";
  if (reason) {
    const comp = checkContentCompliance(reason, { ...(await loadComplianceContext()), category: "质保返修响应" });
    if (comp.tier !== "ok") {
      await logComplianceHit({ userId: user.id, source: "warranty.respond", tier: comp.tier, reasons: comp.reasons, text: reason, categoryKey: "质保返修响应" });
    }
    if (comp.tier === "hard") {
      return NextResponse.json({ error: COMPLIANCE_MESSAGE, code: "COMPLIANCE_BLOCKED" }, { status: 400 });
    }
  }

  const svc = getServiceClient();
  const result = await respondToClaim(svc, {
    claimId,
    userId: user.id,
    action,
    reason,
    evidencePhotos: body.evidencePhotos,
  });
  if (!result.ok) {
    return NextResponse.json({ error: result.message, code: result.code }, { status: result.status });
  }
  return NextResponse.json({ claim: result.data });
});
