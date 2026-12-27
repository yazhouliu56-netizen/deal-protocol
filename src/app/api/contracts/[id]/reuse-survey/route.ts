import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";

/**
 * 批21 MIT 私密再约问卷：仅平台风控（管理员）可见，绝不进入公开名片/公开接口（不回写任何对外聚合）。
 */
export const POST = withAuth(async (req: Request, user, ...args: unknown[]) => {
  const contractId = (await (args[0] as { params: Promise<{ id: string }> }).params).id;
  const body = (await req.json().catch(() => ({}))) as { wouldReuse?: unknown };
  if (typeof body.wouldReuse !== "boolean") {
    return NextResponse.json({ error: "wouldReuse 须为布尔" }, { status: 400 });
  }
  const svc = getServiceClient();
  const { data: contract } = await svc
    .from("contracts")
    .select("id, customer_id, provider_id, fund_status")
    .eq("id", contractId)
    .maybeSingle();
  const c = contract as { customer_id?: string | null; provider_id?: string | null; fund_status?: string | null } | null;
  if (!c) return NextResponse.json({ error: "合同不存在" }, { status: 404 });
  if (c.customer_id !== user.id) {
    return NextResponse.json({ error: "仅本单买家可填写私密问卷" }, { status: 403 });
  }
  if (c.fund_status !== "SETTLED" && c.fund_status !== "COMPLETED") {
    return NextResponse.json({ error: "结算后才可填写私密问卷" }, { status: 409 });
  }
  const { error } = await svc.from("private_reuse_surveys").upsert(
    {
      contract_id: contractId,
      reviewer_id: user.id,
      provider_id: c.provider_id ?? "",
      would_reuse: body.wouldReuse,
    },
    { onConflict: "contract_id" },
  );
  if (error) return NextResponse.json({ error: "问卷提交失败，请稍后重试" }, { status: 500 });
  return NextResponse.json({ ok: true });
});
