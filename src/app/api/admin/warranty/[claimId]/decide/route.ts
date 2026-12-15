import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { checkRateLimitDb } from "@/lib/rate-limit";
import { isAdminProfile } from "@/lib/role";
import { decideDisputedClaim } from "@/lib/warranty/service";

/** 批17B 管理员裁定超范围申辩：uphold_scope 免扣关闭 / in_warranty 按拒保违约扣分。 */
export const POST = withAuth(async (req, user, ...args) => {
  const claimId = (await (args[0] as { params: Promise<{ claimId: string }> }).params).claimId;
  const svc = getServiceClient();
  const { data: prof } = await svc.from("profiles").select("role, roles").eq("id", user.id).maybeSingle();
  if (!isAdminProfile(prof as { role?: string; roles?: unknown } | null)) {
    return NextResponse.json({ error: "仅管理员可裁定" }, { status: 403 });
  }
  const rl = await checkRateLimitDb(`warranty-decide:${user.id}`, { windowMs: 3600_000, maxRequests: 30 });
  if (!rl.allowed) return NextResponse.json({ error: "操作过于频繁，请稍后再试" }, { status: 429 });

  const body = (await req.json().catch(() => ({}))) as { decision?: unknown };
  const decision = body.decision === "uphold_scope" || body.decision === "in_warranty" ? body.decision : null;
  if (!decision) return NextResponse.json({ error: "无效的裁定（应为 uphold_scope / in_warranty）" }, { status: 400 });

  const result = await decideDisputedClaim(svc, { claimId, adminId: user.id, decision });
  if (!result.ok) {
    return NextResponse.json({ error: result.message, code: result.code }, { status: result.status });
  }
  return NextResponse.json({ claim: result.data });
});
