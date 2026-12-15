import { NextResponse } from "next/server";
import { randomBytes } from "node:crypto";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";

/**
 * 批15 亲友行程令牌创建：合同当事方在 HELD 阶段生成免登录追踪链接。
 * 令牌 48 位随机 hex；过期 = 结案后 24h（未结案时 now+7 天），页面侧零 PII 脱敏渲染。
 */
export const POST = withAuth(async (req, user) => {
  const body = (await req.json().catch(() => ({}))) as { contractId?: unknown };
  const contractId = typeof body.contractId === "string" ? body.contractId : "";
  if (!contractId) return NextResponse.json({ error: "缺少 contractId" }, { status: 400 });

  const svc = getServiceClient();
  const { data: contract } = await svc
    .from("contracts")
    .select("id, customer_id, provider_id, fund_status, settled_at, updated_at")
    .eq("id", contractId)
    .maybeSingle();
  const c = contract as {
    customer_id?: string; provider_id?: string; fund_status?: string | null;
    settled_at?: string | null; updated_at?: string | null;
  } | null;
  if (!c) return NextResponse.json({ error: "合同不存在" }, { status: 404 });
  if (c.customer_id !== user.id && c.provider_id !== user.id) {
    return NextResponse.json({ error: "仅合同当事双方可分享行程" }, { status: 403 });
  }

  const settledAt = c.settled_at ?? (c.fund_status === "SETTLED" ? c.updated_at : null);
  const expiresAt = settledAt
    ? new Date(Date.parse(settledAt) + 24 * 3600_000).toISOString()
    : new Date(Date.now() + 7 * 24 * 3600_000).toISOString();
  const token = randomBytes(24).toString("hex");
  const { error } = await svc.from("safety_shares").insert({
    token,
    user_id: user.id,
    contract_id: contractId,
    expires_at: expiresAt,
  });
  if (error) return NextResponse.json({ error: "生成失败，请稍后重试" }, { status: 500 });
  return NextResponse.json(
    { token, url: `/safety/share/${token}`, expiresAt },
    { status: 201 },
  );
});
