import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";

/**
 * 模块6 跨页未读聚合：返回当前用户在每份合同下的未读聊天数（仅 >0 的合同）。
 * GET /api/chat/unread → { unread: { [contractId]: count } }
 * 口径与合同页一致：对方发出、我方 read 列为空、text/image。
 */
export const GET = withAuth(async (_req, user) => {
  const svc = getServiceClient();

  const { data: asCustomer } = await svc
    .from("contracts")
    .select("id")
    .eq("customer_id", user.id);
  const { data: asProvider } = await svc
    .from("contracts")
    .select("id")
    .eq("provider_id", user.id);

  const customerIds = ((asCustomer ?? []) as Array<{ id: string }>).map((r) => r.id);
  const providerIds = ((asProvider ?? []) as Array<{ id: string }>).map((r) => r.id);

  const unread: Record<string, number> = {};
  const countFor = async (ids: string[], readCol: string) => {
    if (ids.length === 0) return;
    const { data } = await svc
      .from("contract_messages")
      .select("contract_id")
      .in("contract_id", ids)
      .neq("sender_id", user.id)
      .in("msg_type", ["text", "image"])
      .is(readCol, null)
      .limit(1000);
    for (const row of (data ?? []) as Array<{ contract_id: string }>) {
      unread[row.contract_id] = (unread[row.contract_id] ?? 0) + 1;
    }
  };

  await countFor(customerIds, "read_by_customer_at");
  await countFor(providerIds, "read_by_provider_at");

  return NextResponse.json({ unread });
});
