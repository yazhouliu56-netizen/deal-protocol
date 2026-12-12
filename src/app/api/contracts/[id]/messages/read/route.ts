import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { isAdminProfile } from "@/lib/role";

/**
 * 13B 标记已读：把对方发出且我方未读列为空的消息置为当前时刻（按我方角色写对应列）。
 */
export const POST = withAuth(async (_req: Request, user, ...rest: unknown[]) => {
  const { id: contractId } = await (rest[0] as { params: Promise<{ id: string }> }).params;
  const svc = getServiceClient();
  const { data: contract } = await svc
    .from("contracts")
    .select("customer_id, provider_id")
    .eq("id", contractId)
    .maybeSingle();
  const c = contract as { customer_id?: string; provider_id?: string } | null;
  if (!c?.customer_id || !c?.provider_id) {
    return NextResponse.json({ error: "合同不存在" }, { status: 404 });
  }
  const side =
    user.id === c.customer_id ? "customer" : user.id === c.provider_id ? "provider" : null;
  if (!side) {
    const { data: profile } = await svc.from("profiles").select("role, roles").eq("id", user.id).maybeSingle();
    if (!isAdminProfile(profile as { role?: string; roles?: unknown } | null)) {
      return NextResponse.json({ error: "仅合同当事双方可标记已读" }, { status: 403 });
    }
    return NextResponse.json({ marked: 0 });
  }

  const col = side === "customer" ? "read_by_customer_at" : "read_by_provider_at";
  const nowIso = new Date().toISOString();
  const { data, error } = await svc
    .from("contract_messages")
    .update({ [col]: nowIso })
    .eq("contract_id", contractId)
    .neq("sender_id", user.id)
    .is(col, null)
    .select("id");
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ marked: (data ?? []).length });
});
