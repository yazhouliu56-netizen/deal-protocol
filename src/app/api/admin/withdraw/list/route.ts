import { NextResponse } from "next/server"
import { withAuth } from "@/lib/api-auth"
import { getServiceClient } from "@/lib/supabase-client"

import { isAdminProfile } from "@/lib/role";
export const GET = withAuth(async (req, user) => {
  const svc = getServiceClient()

  const { data: profile } = await svc
    .from("profiles")
    .select("role, roles")
    .eq("id", user.id)
    .single()

  if (!isAdminProfile(profile)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 })
  }

  const { data: withdrawals, error } = await svc
    .from("withdrawal_requests")
    .select("*, profiles:provider_id(name, email, credit_score)")
    .eq("status", "pending")
    .order("created_at", { ascending: true })

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 })
  }

  // 模块10 智能风控标记数据：每位服务方名下 OPEN 争议数（合同域）
  const rows = (withdrawals || []) as Array<Record<string, unknown>>;
  const providerIds = [...new Set(rows.map((r) => String(r.provider_id ?? "")).filter(Boolean))];
  const openByProvider = new Map<string, number>();
  if (providerIds.length > 0) {
    const { data: contracts } = await svc
      .from("contracts")
      .select("id, provider_id")
      .in("provider_id", providerIds)
      .limit(500);
    const contractProvider = new Map<string, string>();
    for (const c of (contracts ?? []) as Array<{ id: string; provider_id: string }>) {
      contractProvider.set(String(c.id), String(c.provider_id));
    }
    if (contractProvider.size > 0) {
      const { data: openDisputes } = await svc
        .from("disputes")
        .select("contract_id, status")
        .in("contract_id", [...contractProvider.keys()])
        .eq("status", "OPEN")
        .limit(500);
      for (const d of (openDisputes ?? []) as Array<{ contract_id: string }>) {
        const pid = contractProvider.get(String(d.contract_id));
        if (pid) openByProvider.set(pid, (openByProvider.get(pid) ?? 0) + 1);
      }
    }
  }
  const enriched = rows.map((r) => ({
    ...r,
    credit_score: (r.profiles as { credit_score?: number } | null)?.credit_score ?? null,
    openDisputeCount: openByProvider.get(String(r.provider_id ?? "")) ?? 0,
  }));

  return NextResponse.json(enriched)
})
