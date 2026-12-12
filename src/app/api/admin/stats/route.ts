import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { isAdminProfile } from "@/lib/role";

/**
 * 13A 管理统计单一口径（/admin 根页与 /admin/dashboard 共用）：
 * 在途需求 / 已结算合同 / 滞留异常（旧口径保留）+ 今日新增 / 担保总额 / 待审证照 /
 * 待审提现 / 待裁争议 / 24h 合规命中。403 明确报错不伪装成 0（前端须展示错误态）。
 */
export const GET = withAuth(async (_req: Request, user) => {
  const svc = getServiceClient();
  const { data: profile } = await svc
    .from("profiles")
    .select("role, roles")
    .eq("id", user.id)
    .maybeSingle();
  if (!isAdminProfile(profile as { role?: string; roles?: unknown } | null)) {
    return NextResponse.json({ error: "无权访问" }, { status: 403 });
  }

  const dayStart = new Date();
  dayStart.setHours(0, 0, 0, 0);
  const dayAgo = new Date(Date.now() - 24 * 3600_000).toISOString();

  const [
    { count: active },
    { count: completed },
    { data: stale },
    { count: todayNew },
    { data: escrowRows },
    { count: pendingCerts },
    { count: pendingWithdrawals },
    { count: pendingDisputesNew },
    { count: pendingDisputesLegacy },
    { count: complianceHits },
  ] = await Promise.all([
    svc.from("demands").select("id", { count: "exact", head: true }).in("status", ["OPEN", "STARTED"]),
    svc.from("contracts").select("id", { count: "exact", head: true }).eq("fund_status", "SETTLED"),
    svc.from("demands").select("id").eq("status", "STARTED").lt("updated_at", new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString()),
    svc.from("demands").select("id", { count: "exact", head: true }).gte("created_at", dayStart.toISOString()),
    svc.from("contracts").select("amount").eq("fund_status", "HELD"),
    svc.from("profiles").select("id", { count: "exact", head: true }).eq("skills_gate", "CERT_REQUIRED"),
    svc.from("withdrawal_requests").select("id", { count: "exact", head: true }).eq("status", "pending"),
    svc.from("disputes").select("id", { count: "exact", head: true }).eq("status", "OPEN"),
    svc.from("order_disputes").select("id", { count: "exact", head: true }).eq("status", "pending"),
    svc.from("compliance_audit_logs").select("id", { count: "exact", head: true }).gte("created_at", dayAgo),
  ]);

  const escrowAmount = ((escrowRows ?? []) as Array<{ amount: number }>).reduce(
    (s, r) => s + (Number(r.amount) || 0),
    0,
  );

  return NextResponse.json({
    // 旧驾驶舱口径（保留兼容）
    active_count: active ?? 0,
    completed_count: completed ?? 0,
    anomaly_count: (stale ?? []).length,
    // 13A 统一口径（根概览与驾驶舱共用）
    todayNewDemands: todayNew ?? 0,
    activeContracts: (escrowRows ?? []).length,
    escrowAmount,
    pendingCertReviews: pendingCerts ?? 0,
    pendingWithdrawals: pendingWithdrawals ?? 0,
    pendingDisputes: (pendingDisputesNew ?? 0) + (pendingDisputesLegacy ?? 0),
    complianceHits24h: complianceHits ?? 0,
  });
});
