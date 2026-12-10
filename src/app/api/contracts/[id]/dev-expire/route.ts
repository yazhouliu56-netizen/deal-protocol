import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { expireContractIfOverdue } from "@/lib/contract/expire";

/**
 * POST /api/contracts/[id]/dev-expire（3C 本地测试捷径）
 * 仅非生产环境（NODE_ENV !== 'production'）：把 payment_deadline 拨到过去并
 * 立即走惰性过期闭环（作废合同 + 需求释放 + 通知），供双窗口验真超时释放。
 * 生产环境直接 404（端点不存在语义），且仅合同当事方可调用。
 * body: { expireInSeconds?: number }（缺省 -60 = 立即过期；正数 = 延后到该秒数后）
 */
export const POST = withAuth(async (req: Request, user, ...args: unknown[]) => {
  if (process.env.NODE_ENV === "production") {
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }
  const { id: contractId } = await (args[0] as { params: Promise<{ id: string }> }).params;
  const body = (await req.json().catch(() => ({}))) as { expireInSeconds?: unknown };
  const offsetSec =
    typeof body.expireInSeconds === "number" && Number.isFinite(body.expireInSeconds)
      ? body.expireInSeconds
      : -60;

  const svc = getServiceClient();
  const { data: contract } = await svc.from("contracts").select("*").eq("id", contractId).maybeSingle();
  if (!contract) return NextResponse.json({ error: "合同不存在" }, { status: 404 });
  const c = contract as Record<string, unknown> & {
    id: string;
    customer_id?: string | null;
    provider_id?: string | null;
    fund_status?: string | null;
    negotiation_status?: string | null;
    payment_deadline?: string | null;
  };
  if (c.customer_id !== user.id && c.provider_id !== user.id) {
    return NextResponse.json({ error: "仅合同当事双方可用测试捷径" }, { status: 403 });
  }
  if (c.fund_status !== "PENDING_HELD") {
    return NextResponse.json({ error: "合同不在待付款状态，无需过期模拟" }, { status: 409 });
  }

  const deadline = new Date(Date.now() + offsetSec * 1000).toISOString();
  const { error: updErr } = await svc
    .from("contracts")
    .update({ payment_deadline: deadline })
    .eq("id", contractId);
  if (updErr) return NextResponse.json({ error: updErr.message }, { status: 500 });

  const expired = await expireContractIfOverdue(
    svc,
    { ...c, payment_deadline: deadline },
    Date.now(),
  );
  return NextResponse.json({ ok: true, expired, deadline });
});
