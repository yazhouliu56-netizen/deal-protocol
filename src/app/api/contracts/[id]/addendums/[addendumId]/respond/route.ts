import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { checkRateLimit, rateLimitResponse } from "@/lib/rate-limit";
import { AddendumError, respondAddendum, type AddendumResponseAction } from "@/lib/contract/addendums";

/**
 * 批19B 增项三路响应（仅合同买家，withAuth；前端必须 ConfirmDialog 二次确认后调用）：
 * accept 同意进入待补款（accepted_unpaid，付款走 payment/create 增项分支）/ decline_inspection 仅结检测费退余款 / reject 拒绝按原约继续。
 */
export const POST = withAuth(async (req: Request, user, ...args: unknown[]) => {
  const lim = checkRateLimit(`contract-addendum-respond:${user.id}`, { windowMs: 60_000, maxRequests: 20 });
  if (!lim.allowed) return rateLimitResponse(lim.resetAt);
  const { id: contractId, addendumId } = await (args[0] as { params: Promise<{ id: string; addendumId: string }> }).params;
  const body = (await req.json().catch(() => ({}))) as { action?: unknown };
  const action = body.action as AddendumResponseAction | undefined;
  if (action !== "accept" && action !== "decline_inspection" && action !== "reject") {
    return NextResponse.json({ error: "action 须为 accept | decline_inspection | reject" }, { status: 400 });
  }
  try {
    const result = await respondAddendum(getServiceClient(), contractId, addendumId, user.id, action);
    return NextResponse.json({ success: true, ...result });
  } catch (e) {
    if (e instanceof AddendumError) return NextResponse.json({ error: e.message, code: e.code }, { status: e.status });
    return NextResponse.json({ error: e instanceof Error ? e.message : "增项处置失败" }, { status: 500 });
  }
});
