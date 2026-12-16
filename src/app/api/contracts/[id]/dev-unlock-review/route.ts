import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";

/**
 * 批19A 开发辅助：提前解锁评价冷静期（仅非生产环境）。
 * 生产构建恒 404；非生产须合同当事方鉴权（withAuth + 当事方校验）。
 */
export const POST = withAuth(async (_req: Request, user, ...args: unknown[]) => {
  if (process.env.NODE_ENV === "production") {
    return NextResponse.json({ error: "Not Found" }, { status: 404 });
  }
  const { id: contractId } = await (args[0] as { params: Promise<{ id: string }> }).params;
  const svc = getServiceClient();
  const { data: contract } = await svc
    .from("contracts")
    .select("id, customer_id, provider_id, fund_status")
    .eq("id", contractId)
    .maybeSingle();
  const c = contract as { id: string; customer_id?: string | null; provider_id?: string | null; fund_status?: string | null } | null;
  if (!c) return NextResponse.json({ error: "合同不存在" }, { status: 404 });
  if (c.customer_id !== user.id && c.provider_id !== user.id) {
    return NextResponse.json({ error: "仅合同当事双方可解锁" }, { status: 403 });
  }
  if (c.fund_status !== "SETTLED") {
    return NextResponse.json({ error: "合同结算后才可解锁评价" }, { status: 409 });
  }
  const nowIso = new Date().toISOString();
  const { error } = await svc.from("contracts").update({ review_unlock_at: nowIso }).eq("id", contractId);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ success: true, reviewUnlockAt: nowIso });
});
