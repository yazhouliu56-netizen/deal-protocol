import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { computePublishQuota, PUBLISH_DEPOSIT_YUAN } from "@/lib/demand/publish-deposit";
import { checkRateLimit, rateLimitResponse, RULE_DEFAULT } from "@/lib/rate-limit";

/**
 * 模块4 ¥1 防刷诚意发布金缴纳（独立于合同款，不进合同账）：
 * 本周免费额度用尽时发单前缴一笔，落 demand_publish_deposits(paid)；
 * 该单成功托管 HELD 后原路退回，未成交到期/取消没收（见 lib/demand/publish-deposit）。
 * 本地测试通道以 mock 流水号记账；真实通道上线时此处接支付适配器直付 ¥1。
 */
export const POST = withAuth(async (req, user) => {
  const lim = checkRateLimit(`publish-deposit:${user.id}`, RULE_DEFAULT);
  if (!lim.allowed) return rateLimitResponse(lim.resetAt);
  const svc = getServiceClient();
  const quota = await computePublishQuota(svc, user.id);
  if (!quota.depositRequired) {
    return NextResponse.json({ reason: "本周免费额度充足，无需缴纳诚意金", code: "DEPOSIT_NOT_REQUIRED" }, { status: 409 });
  }
  const paymentRef = `mock_dep_${crypto.randomUUID()}`;
  const { data, error } = await svc
    .from("demand_publish_deposits")
    .insert({
      user_id: user.id,
      amount: PUBLISH_DEPOSIT_YUAN,
      status: "paid",
      payment_ref: paymentRef,
    })
    .select("id, amount, status, payment_ref, created_at")
    .single();
  if (error) return NextResponse.json({ error: "诚意金缴纳失败" }, { status: 500 });
  return NextResponse.json({ deposit: data, paymentRef }, { status: 201 });
});
