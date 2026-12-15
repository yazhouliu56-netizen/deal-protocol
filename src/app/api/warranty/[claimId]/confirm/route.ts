import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { checkRateLimitDb } from "@/lib/rate-limit";
import { confirmClaimCompletion } from "@/lib/warranty/service";

/** 批17B 需求方确认返修合格结案（proof_submitted → completed）。 */
export const POST = withAuth(async (_req, user, ...args) => {
  const claimId = (await (args[0] as { params: Promise<{ claimId: string }> }).params).claimId;
  const rl = await checkRateLimitDb(`warranty-confirm:${user.id}`, { windowMs: 3600_000, maxRequests: 20 });
  if (!rl.allowed) return NextResponse.json({ error: "操作过于频繁，请稍后再试" }, { status: 429 });

  const svc = getServiceClient();
  const result = await confirmClaimCompletion(svc, { claimId, userId: user.id });
  if (!result.ok) {
    return NextResponse.json({ error: result.message, code: result.code }, { status: result.status });
  }
  return NextResponse.json({ claim: result.data });
});
