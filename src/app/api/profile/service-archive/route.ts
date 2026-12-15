import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { archiveEntryFor, loadCycleByAmmo, type ArchiveSourceContract } from "@/lib/profile/service-archive";
import { resolvePiiPlaintext } from "@/base/safe/pii-crypto";

/** 批18 我的服务档案（仅本人）：已结算历史 + 保养周期到期高亮 + 一键关闭单条提醒（dismissal 行幂等）。 */
export const GET = withAuth(async (_req, user) => {
  const svc = getServiceClient();
  const cycles = await loadCycleByAmmo(svc);
  const { data: contracts } = await svc
    .from("contracts")
    .select("id, ammo_id, terms, settled_at, warranty_expires_at, provider_id, customer_id")
    .eq("customer_id", user.id)
    .eq("fund_status", "SETTLED")
    .order("settled_at", { ascending: false })
    .limit(50);
  const rows = (contracts ?? []) as Array<ArchiveSourceContract>;
  if (rows.length === 0) return NextResponse.json({ entries: [] });

  const { data: reminders } = await svc
    .from("maintenance_reminders")
    .select("contract_id, dismissed_at")
    .eq("user_id", user.id)
    .in(
      "contract_id",
      rows.map((r) => r.id),
    );
  const dismissed = new Set(
    ((reminders ?? []) as Array<{ contract_id: string; dismissed_at?: string | null }>)
      .filter((r) => r.dismissed_at)
      .map((r) => r.contract_id),
  );

  // 服务方脱敏称呼：与公开名片同口径（真名同名掩码），绝不下发真名/联系方式
  const providerIds = [...new Set(rows.map((r) => r.provider_id).filter(Boolean))] as string[];
  const labelById = new Map<string, string>();
  if (providerIds.length > 0) {
    try {
      const { data: profs } = await svc
        .from("profiles")
        .select("id, name, verification_real_name")
        .in("id", providerIds);
      for (const p of (profs ?? []) as Array<Record<string, unknown>>) {
        const name = String(p.name ?? "").trim() || "服务方";
        const real = p.verification_real_name ? resolvePiiPlaintext(String(p.verification_real_name)) : null;
        labelById.set(String(p.id), real && name === real.trim() ? `${name.slice(0, 1)}**` : name);
      }
    } catch {
      /* 称呼缺失按缺省展示 */
    }
  }

  const entries = rows.map((c) =>
    archiveEntryFor(c, cycles, dismissed, labelById.get(String(c.provider_id ?? "")) ?? "服务方"),
  );
  return NextResponse.json({ entries });
});

export const POST = withAuth(async (req, user) => {
  const body = (await req.json().catch(() => ({}))) as { contractId?: unknown; action?: unknown };
  if (body.action !== "dismiss") {
    return NextResponse.json({ error: "无效的操作" }, { status: 400 });
  }
  const contractId = typeof body.contractId === "string" ? body.contractId : "";
  if (!contractId) return NextResponse.json({ error: "缺少合同 ID" }, { status: 400 });

  const svc = getServiceClient();
  // 仅本人合同可关闭提醒（防越权写他人台账）
  const { data: ctr } = await svc
    .from("contracts")
    .select("id, customer_id")
    .eq("id", contractId)
    .maybeSingle();
  if (!(ctr as { customer_id?: string } | null)?.customer_id || (ctr as { customer_id: string }).customer_id !== user.id) {
    return NextResponse.json({ error: "合同不存在或无权操作" }, { status: 403 });
  }
  const nowIso = new Date().toISOString();
  const { error } = await svc.from("maintenance_reminders").upsert(
    { user_id: user.id, contract_id: contractId, sent_at: nowIso, dismissed_at: nowIso },
    { onConflict: "user_id,contract_id" },
  );
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true });
});
