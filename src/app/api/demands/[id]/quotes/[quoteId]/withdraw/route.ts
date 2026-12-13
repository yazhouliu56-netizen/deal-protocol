import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";

/** 模块2 撤回本人待选报价（仅本人、仅 pending）。 */
export const POST = withAuth(async (_req, user, ...args: unknown[]) => {
  const params = await (args[0] as { params: Promise<{ id: string; quoteId: string }> }).params;
  const svc = getServiceClient();
  const { data, error } = await svc
    .from("demand_quotes")
    .update({ status: "withdrawn", updated_at: new Date().toISOString() })
    .eq("id", params.quoteId)
    .eq("demand_id", params.id)
    .eq("provider_id", user.id)
    .eq("status", "pending")
    .select("id");
  if (error) return NextResponse.json({ error: "撤回失败" }, { status: 500 });
  if (!data || (data as unknown[]).length === 0) {
    return NextResponse.json({ reason: "报价不存在或已锁定，无法撤回", code: "QUOTE_NOT_WITHDRAWABLE" }, { status: 409 });
  }
  return NextResponse.json({ ok: true });
});
