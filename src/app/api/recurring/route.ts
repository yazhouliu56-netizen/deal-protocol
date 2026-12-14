import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { listMyRecurringPlans } from "@/lib/recurring/plans";

/** 批12 我的周期契约列表（我是买家或服务方任一侧的计划）。 */
export const GET = withAuth(async (_req, user) => {
  const svc = getServiceClient();
  const plans = await listMyRecurringPlans(svc, user.id);
  return NextResponse.json({ plans });
});
