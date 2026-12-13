import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getRouteClient } from "@/lib/supabase-route-client";
import { getServiceClient } from "@/lib/supabase-client";

export const GET = withAuth(async (req, user, ...args) => {
  const { id } = await (args[0] as { params: Promise<{ id: string }> }).params;
  const supabase = await getRouteClient();

  const { data: contract, error: contractError } = await supabase
    .from("contracts")
    .select("id, fund_status, customer_id, provider_id")
    .eq("id", id)
    .single();

  if (contractError || !contract) {
    return NextResponse.json({ error: "订单不存在" }, { status: 404 });
  }

  if (contract.customer_id !== user.id && contract.provider_id !== user.id) {
    return NextResponse.json({ error: "无权访问" }, { status: 403 });
  }

  // 当事方校验已在上方以会话客户端完成；流水走 service 读（payments 表无登录态读策略）
  const svc = getServiceClient();
  const { data: payments } = await svc
    .from("payments")
    .select("id, channel, amount, status, provider_payment_id, created_at")
    .eq("contract_id", id)
    .order("created_at", { ascending: false });

  return NextResponse.json({
    orderId: contract.id,
    fundStatus: contract.fund_status,
    payments: payments ?? [],
  });
});
