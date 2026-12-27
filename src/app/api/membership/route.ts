import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { checkRateLimit, rateLimitResponse } from "@/lib/rate-limit";
import { activateMembership, grantActivationPerks, listUsableVouchers, loadMembership } from "@/lib/membership/service";

/**
 * 批19C 超级会员：GET 查看本人会员态与券；POST 本地测试通道模拟开通（30 天，mock 记账不真实收款）。
 * 终端用户界面零切换开关（本接口仅会员页自用）。
 */
export const GET = withAuth(async (_req: Request, user) => {
  const svc = getServiceClient();
  const [view, vouchers] = await Promise.all([
    loadMembership(svc, user.id).catch(() => null),
    listUsableVouchers(svc, user.id).catch(() => []),
  ]);
  return NextResponse.json({ membership: view, vouchers });
});

export const POST = withAuth(async (req: Request, user) => {
  const lim = checkRateLimit(`membership-activate:${user.id}`, { windowMs: 60_000, maxRequests: 10 });
  if (!lim.allowed) return rateLimitResponse(lim.resetAt);
  const svc = getServiceClient();
  const result = await activateMembership(svc, user.id);
  // 批20：开通礼包（4 张改期/违约豁免卡 + 当月比例免服务费券；幂等不重发）
  const perks = await grantActivationPerks(svc, user.id).catch(() => null);
  const view = await loadMembership(svc, user.id).catch(() => null);
  return NextResponse.json({
    success: true,
    ...result,
    membership: view,
    rescheduleCardsGranted: perks?.cardsGranted ?? 0,
    feeWaiverPct: perks?.feeWaiver.discountPct ?? null,
  });
});
