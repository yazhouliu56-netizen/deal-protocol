import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { checkRateLimitDb } from "@/lib/rate-limit";
import { submitClaimProof } from "@/lib/warranty/service";

/** 批17B 服务方返修交验（accepted → proof_submitted，带完工图）。 */
export const POST = withAuth(async (req, user, ...args) => {
  const claimId = (await (args[0] as { params: Promise<{ claimId: string }> }).params).claimId;
  const rl = await checkRateLimitDb(`warranty-proof:${user.id}`, { windowMs: 3600_000, maxRequests: 20 });
  if (!rl.allowed) return NextResponse.json({ error: "操作过于频繁，请稍后再试" }, { status: 429 });

  const body = (await req.json().catch(() => ({}))) as { photos?: unknown; photoUrls?: unknown; note?: unknown };
  const svc = getServiceClient();
  const result = await submitClaimProof(svc, {
    claimId,
    userId: user.id,
    photos: body.photoUrls ?? body.photos,
    note: typeof body.note === "string" ? body.note : undefined,
  });
  if (!result.ok) {
    return NextResponse.json({ error: result.message, code: result.code }, { status: result.status });
  }
  return NextResponse.json({ claim: result.data });
});
