import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { offerGoodwill, respondGoodwill, loadPendingGoodwill, RemoteError } from "@/lib/remote/service";

/**
 * 批21 服务方主动小额自赔（¥10~¥50，免违约扣分）：
 * - POST {action:"offer", amountYuan, apology} 服务方发起；
 * - POST {action:"accept"|"reject"} 买家回应（接受即转账或结算扣退）。
 */
/** 22B 纯加法读口：本单待确认主动补偿（无则 pending=null），供合同页买家双钮按需自隐；POST 契约不变。 */
export const GET = withAuth(async (_req: Request, user, ...args: unknown[]) => {
  const contractId = (await (args[0] as { params: Promise<{ id: string }> }).params).id;
  const svc = getServiceClient();
  try {
    const pending = await loadPendingGoodwill(svc, contractId, user.id);
    return NextResponse.json({ ok: true, pending });
  } catch (e) {
    if (e instanceof RemoteError) return NextResponse.json({ error: e.message, code: e.code }, { status: e.status });
    throw e;
  }
});

export const POST = withAuth(async (req: Request, user, ...args: unknown[]) => {
  const contractId = (await (args[0] as { params: Promise<{ id: string }> }).params).id;
  const body = (await req.json().catch(() => ({}))) as {
    action?: unknown; amountYuan?: unknown; apology?: unknown;
  };
  const svc = getServiceClient();
  try {
    if (body.action === "offer") {
      const row = await offerGoodwill(
        svc,
        contractId,
        user.id,
        Number(body.amountYuan),
        typeof body.apology === "string" ? body.apology : "",
      );
      return NextResponse.json({ ok: true, goodwill: row });
    }
    if (body.action === "accept" || body.action === "reject") {
      const res = await respondGoodwill(svc, contractId, user.id, body.action === "accept");
      return NextResponse.json({ ok: true, ...res });
    }
    return NextResponse.json({ error: "action 仅支持 offer/accept/reject" }, { status: 400 });
  } catch (e) {
    if (e instanceof RemoteError) return NextResponse.json({ error: e.message, code: e.code }, { status: e.status });
    throw e;
  }
});
