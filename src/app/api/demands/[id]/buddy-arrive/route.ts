import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { checkRateLimit, rateLimitResponse } from "@/lib/rate-limit";
import { markBuddyArrival } from "@/lib/contract/participants";

/** 批19B/C 搭子碰面签到：参与者互点到场；双方到齐后守约金全额退回 + 正向加分。 */
export const POST = withAuth(async (req: Request, user, ...args: unknown[]) => {
  const lim = checkRateLimit(`buddy-arrive:${user.id}`, { windowMs: 60_000, maxRequests: 20 });
  if (!lim.allowed) return rateLimitResponse(lim.resetAt);
  const { id: demandId } = await (args[0] as { params: Promise<{ id: string }> }).params;
  try {
    const result = await markBuddyArrival(getServiceClient(), demandId, user.id);
    return NextResponse.json({ success: true, ...result });
  } catch (e) {
    const code = (e as { code?: string }).code ?? "ARRIVE_FAILED";
    const status = (e as { status?: number }).status ?? 500;
    return NextResponse.json({ error: e instanceof Error ? e.message : "签到失败", code }, { status });
  }
});
