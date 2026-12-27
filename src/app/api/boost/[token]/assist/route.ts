import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { assistBoost, BoostError } from "@/lib/feedback/service";

/** 批21 单次助力（登录亲友点击即预锁入账；水位见底返回 FEEDBACK_PAUSED）。 */
export const POST = withAuth(async (_req: Request, user, ...args: unknown[]) => {
  const token = (await (args[0] as { params: Promise<{ token: string }> }).params).token;
  try {
    const res = await assistBoost(getServiceClient(), token, user.id);
    return NextResponse.json({
      ok: true,
      amountYuan: res.computed.amountYuan,
      critKind: res.computed.critKind,
      remainingYuan: res.remainingYuan,
      balanceYuanAfter: res.balanceYuanAfter,
      assist: res.assist,
    });
  } catch (e) {
    if (e instanceof BoostError) return NextResponse.json({ error: e.message, code: e.code }, { status: e.status });
    throw e;
  }
});
