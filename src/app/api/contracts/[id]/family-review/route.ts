import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { checkRateLimit, rateLimitResponse } from "@/lib/rate-limit";
import { FAMILY_REVIEW_TTL_MS } from "@/lib/family/review-token";

/**
 * 批19A 生成子女只读把关链接：合同当事方（withAuth + 当事方校验 + 限流）创建 7 天令牌，
 * 免登录页 /family/review/[token] 只读脱敏核对（类目/金额/阶段），结案作废。
 */
export const POST = withAuth(async (req: Request, user, ...args: unknown[]) => {
  const lim = checkRateLimit(`family-review-create:${user.id}`, { windowMs: 60_000, maxRequests: 10 });
  if (!lim.allowed) return rateLimitResponse(lim.resetAt);
  const { id: contractId } = await (args[0] as { params: Promise<{ id: string }> }).params;
  const svc = getServiceClient();
  const { data: contract } = await svc
    .from("contracts")
    .select("id, customer_id, provider_id, fund_status")
    .eq("id", contractId)
    .maybeSingle();
  const c = contract as { id: string; customer_id?: string | null; provider_id?: string | null; fund_status?: string | null } | null;
  if (!c) return NextResponse.json({ error: "合同不存在" }, { status: 404 });
  if (c.customer_id !== user.id && c.provider_id !== user.id) {
    return NextResponse.json({ error: "仅合同当事双方可生成把关链接" }, { status: 403 });
  }
  if (c.fund_status === "SETTLED" || c.fund_status === "CANCELLED") {
    return NextResponse.json({ error: "合同已结案，把关链接已作废" }, { status: 409 });
  }
  const token = crypto.randomUUID().replace(/-/g, "") + crypto.randomUUID().replace(/-/g, "").slice(0, 16);
  const expiresAt = new Date(Date.now() + FAMILY_REVIEW_TTL_MS).toISOString();
  const { error } = await svc.from("family_review_tokens").insert({
    token,
    contract_id: contractId,
    created_by: user.id,
    expires_at: expiresAt,
  });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ success: true, token, path: `/family/review/${token}`, expiresAt });
});
