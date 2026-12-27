import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { HouseholdError, onboardMemberOrThrow } from "@/lib/household/service";
import {
  activateMembership,
  ensureMonthlyFeeWaiverVoucher,
  grantActivationPerks,
  loadEffectiveMembership,
} from "@/lib/membership/service";

/**
 * 批20 家庭护航会员：
 * - POST {accountGroupId} 开通（限家庭成员）→ 本人行标记家庭归属 + 发 4 张豁免卡 + 当月免服务费券；
 * - GET ?groupId= 读取有效权益（含继承解析；持卡人本人访问时惰性补发当月比例券）。
 */
export const POST = withAuth(async (req, user) => {
  const body = (await req.json().catch(() => ({}))) as { accountGroupId?: unknown };
  const accountGroupId = typeof body.accountGroupId === "string" && body.accountGroupId ? body.accountGroupId : null;
  const svc = getServiceClient();
  try {
    if (accountGroupId) await onboardMemberOrThrow(svc, accountGroupId, user.id);
    const nowMs = Date.now();
    const activated = await activateMembership(svc, user.id, nowMs, { accountGroupId });
    const perks = await grantActivationPerks(svc, user.id, nowMs);
    return NextResponse.json({
      active: activated.active,
      expiresAt: activated.expiresAt,
      rescheduleCardsGranted: perks.cardsGranted,
      feeWaiverPct: perks.feeWaiver.discountPct,
    });
  } catch (e) {
    if (e instanceof HouseholdError) return NextResponse.json({ error: e.message, code: e.code }, { status: e.status });
    return NextResponse.json({ error: "开通家庭护航会员失败" }, { status: 500 });
  }
});

export const GET = withAuth(async (req, user) => {
  const groupId = new URL(req.url).searchParams.get("groupId");
  const accountGroupId = groupId && groupId !== "null" ? groupId : null;
  const svc = getServiceClient();
  try {
    const eff = await loadEffectiveMembership(svc, user.id, { accountGroupId });
    // 持卡人本人：惰性确保当月比例免服务费券（后续月份无 cron 时的补发口）。
    if (eff.view.active && eff.holderUserId === user.id) {
      await ensureMonthlyFeeWaiverVoucher(svc, user.id).catch(() => null);
    }
    return NextResponse.json({
      active: eff.view.active,
      inherited: eff.inherited,
      holderUserId: eff.holderUserId,
      expiresAt: eff.view.expiresAt,
      monthlyCommissionSavedYuan: eff.view.monthlyCommissionSavedYuan,
      perks: eff.view.perks,
    });
  } catch (e) {
    if (e instanceof HouseholdError) return NextResponse.json({ error: e.message, code: e.code }, { status: e.status });
    return NextResponse.json({ error: "读取会员权益失败" }, { status: 500 });
  }
});
