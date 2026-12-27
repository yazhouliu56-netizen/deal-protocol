import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { BoostError, createBoostSession, confirmProviderTrust } from "@/lib/feedback/service";

/**
 * 批21 72 小时助力窗：
 * - POST {action:"confirm_trust"} 服务方守信确认（开启前置）；
 * - POST {action:"create"} 本单买家开启（结算+2h冷静窗+客观评价+服务方守信确认后）。
 */
export const POST = withAuth(async (req: Request, user, ...args: unknown[]) => {
  const contractId = (await (args[0] as { params: Promise<{ id: string }> }).params).id;
  const body = (await req.json().catch(() => ({}))) as { action?: unknown };
  const svc = getServiceClient();
  try {
    if (body.action === "confirm_trust") {
      await confirmProviderTrust(svc, contractId, user.id);
      return NextResponse.json({ ok: true, providerTrustConfirmed: true });
    }
    const session = await createBoostSession(svc, contractId, user.id);
    return NextResponse.json({ ok: true, session });
  } catch (e) {
    if (e instanceof BoostError) return NextResponse.json({ error: e.message, code: e.code }, { status: e.status });
    throw e;
  }
});
