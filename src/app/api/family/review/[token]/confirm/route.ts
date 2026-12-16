import { NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase-client";
import { checkRateLimitDb, rateLimitResponse } from "@/lib/rate-limit";
import { confirmFamilyReview } from "@/lib/family/review-token";

/**
 * 批19A 家人协助核对留痕（免登录公开端点，令牌本身即凭据）：
 * 校验令牌有效性后落 confirmed_at；结案/过期/作废令牌拒绝。限流按 IP。
 */
export const POST = async (req: Request, ...args: unknown[]) => {
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  const lim = await checkRateLimitDb(`family-review-confirm:${ip}`, { windowMs: 60_000, maxRequests: 20 }).catch(() => null);
  if (lim && !lim.allowed) return rateLimitResponse(lim.resetAt);
  const { token } = await (args[0] as { params: Promise<{ token: string }> }).params;
  const svc = getServiceClient();
  const result = await confirmFamilyReview(svc, token);
  if (!result.ok) {
    return NextResponse.json({ error: "LINK_INVALID", reason: result.reason ?? "not_found" }, { status: 410 });
  }
  return NextResponse.json({ success: true, confirmed: true });
};
