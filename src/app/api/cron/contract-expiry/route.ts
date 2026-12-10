import { NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase-client";
import { expireContractIfOverdue } from "@/lib/contract/expire";

/**
 * GET /api/cron/contract-expiry（3B Task3 · CRON_SECRET 自证节拍）：
 * 批量扫描已超 payment_deadline 仍 PENDING_HELD 未锁定的合同，逐个作废并
 * 把需求释放回 OPEN 大厅（与惰性过期检查同一实现）。建议每小时由 Vercel Cron 触发。
 */
export async function GET(request: Request) {
  const cronSecret = process.env.CRON_SECRET;
  const authHeader = request.headers.get("authorization");
  if (!cronSecret || authHeader !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const svc = getServiceClient();
  const nowIso = new Date().toISOString();
  const { data: rows, error } = await svc
    .from("contracts")
    .select("id, demand_id, customer_id, provider_id, fund_status, negotiation_status, payment_deadline")
    .eq("fund_status", "PENDING_HELD")
    .in("negotiation_status", ["DRAFT", "PENDING_COUNTERPARTY_CONFIRM"])
    .lt("payment_deadline", nowIso)
    .order("payment_deadline", { ascending: true })
    .limit(100);
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
  let expired = 0;
  for (const row of (rows ?? []) as Array<Record<string, unknown>>) {
    const did = await expireContractIfOverdue(
      svc,
      row as unknown as Parameters<typeof expireContractIfOverdue>[1],
    );
    if (did) expired += 1;
  }
  return NextResponse.json({ success: true, scanned: (rows ?? []).length, expired });
}
