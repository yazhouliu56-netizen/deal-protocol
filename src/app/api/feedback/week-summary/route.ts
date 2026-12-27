import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { getFeedbackWeekSummary } from "@/lib/feedback/service";

/** 批21 钱包双卡实时汇总：供给绩效预期加奖率+全优匿名金额榜 / 需求守信回馈余量水位。 */
export const GET = withAuth(async (_req: Request, user) => {
  const summary = await getFeedbackWeekSummary(getServiceClient(), user.id);
  return NextResponse.json(summary);
});
