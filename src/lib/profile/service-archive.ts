/**
 * 批18 服务档案与保养唤醒（纯计算 + cron 巡检）：
 * - 档案只汇总本人已结算合同（时间/类目/脱敏服务方/距今/建议下次日）；
 * - 到期 = 距结算天数 ≥ 模板保养周期且未被买家关闭；唤醒通知每合同至多 1 次（唯一键幂等）。
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { parseTermsObject, warrantyDaysFromTerms } from "@/lib/warranty/core";
import { maintenanceCycleDaysFromPricingConfig } from "@/lib/ammo/template-config";

type Svc = SupabaseClient;

export interface ArchiveSourceContract {
  id: string;
  ammo_id?: string | null;
  settled_at?: string | null;
  warranty_expires_at?: string | null;
  terms?: unknown;
  provider_id?: string | null;
}

export interface ArchiveEntry {
  contractId: string;
  category: string;
  settledAt: string | null;
  daysSince: number | null;
  cycleDays: number;
  nextSuggestedAt: string | null;
  due: boolean;
  dismissed: boolean;
  warrantyState: "in" | "expired" | "none";
  providerLabel: string;
}

export function archiveEntryFor(
  c: ArchiveSourceContract,
  cycleByAmmo: Map<string, number>,
  dismissedIds: Set<string>,
  providerLabel: string,
  nowMs: number = Date.now(),
): ArchiveEntry {
  const termsObj = parseTermsObject(c.terms);
  const category = typeof termsObj.category === "string" && termsObj.category ? termsObj.category : "服务";
  const ammoId = (typeof c.ammo_id === "string" && c.ammo_id) || (typeof termsObj.ammoId === "string" ? termsObj.ammoId : "");
  const cycleDays = cycleByAmmo.get(ammoId) ?? 0;
  const settledMs = c.settled_at ? Date.parse(c.settled_at) : NaN;
  const daysSince = Number.isFinite(settledMs) ? Math.max(0, Math.floor((nowMs - settledMs) / 86_400_000)) : null;
  const nextSuggestedAt =
    cycleDays > 0 && Number.isFinite(settledMs) ? new Date(settledMs + cycleDays * 86_400_000).toISOString() : null;
  const dismissed = dismissedIds.has(c.id);
  const due = cycleDays > 0 && daysSince != null && daysSince >= cycleDays && !dismissed;
  const wDays = warrantyDaysFromTerms(c.terms);
  const wExpMs = c.warranty_expires_at
    ? Date.parse(c.warranty_expires_at)
    : Number.isFinite(settledMs) && wDays > 0
      ? settledMs + wDays * 86_400_000
      : NaN;
  const warrantyState: ArchiveEntry["warrantyState"] =
    wDays <= 0 && !c.warranty_expires_at ? "none" : Number.isFinite(wExpMs) && wExpMs > nowMs ? "in" : "expired";
  return {
    contractId: c.id,
    category,
    settledAt: c.settled_at ?? null,
    daysSince,
    cycleDays,
    nextSuggestedAt,
    due,
    dismissed,
    warrantyState,
    providerLabel,
  };
}

/** 模板周期映射（ammo_id → maintenanceCycleDays，仅已启用模板）。 */
export async function loadCycleByAmmo(svc: Svc): Promise<Map<string, number>> {
  const map = new Map<string, number>();
  try {
    const { data } = await svc
      .from("ammo_templates")
      .select("ammo_id, pricing_config")
      .eq("enabled", true)
      .limit(200);
    for (const row of (data ?? []) as Array<Record<string, unknown>>) {
      const ammoId = String(row.ammo_id ?? "");
      const days = maintenanceCycleDaysFromPricingConfig(
        (row.pricing_config ?? null) as Parameters<typeof maintenanceCycleDaysFromPricingConfig>[0],
      );
      if (ammoId && days > 0) map.set(ammoId, days);
    }
  } catch {
    /* 模板表缺席按无周期降级 */
  }
  return map;
}

/**
 * 每日唤醒巡检：已结算且到期未提醒的合同发 1 次站内提醒（唯一键幂等），
 * 已被买家关闭提醒（dismissed_at < sent_at 或已关闭行存在）不再重发。
 * 返回本次新发提醒数。
 */
export async function sweepMaintenanceReminders(svc: Svc, now: Date = new Date()): Promise<number> {
  const cycles = await loadCycleByAmmo(svc);
  if (cycles.size === 0) return 0;
  const since = new Date(now.getTime() - 400 * 86_400_000).toISOString();
  const { data: contracts } = await svc
    .from("contracts")
    .select("id, customer_id, ammo_id, settled_at, warranty_expires_at, terms")
    .eq("fund_status", "SETTLED")
    .gte("settled_at", since)
    .limit(500);
  const rows = (contracts ?? []) as Array<ArchiveSourceContract & { customer_id?: string | null }>;
  if (rows.length === 0) return 0;
  const { data: existing } = await svc
    .from("maintenance_reminders")
    .select("contract_id, dismissed_at")
    .in(
      "contract_id",
      rows.map((r) => r.id),
    )
    .limit(500);
  const known = new Map<string, { dismissed_at?: string | null }>();
  for (const r of (existing ?? []) as Array<{ contract_id: string; dismissed_at?: string | null }>) {
    known.set(r.contract_id, r);
  }

  let sent = 0;
  for (const c of rows) {
    if (!c.customer_id || known.has(c.id)) continue;
    const entry = archiveEntryFor(c, cycles, new Set(), "", now.getTime());
    if (!entry.due) continue;
    try {
      const { error } = await svc.from("maintenance_reminders").insert({
        user_id: c.customer_id,
        contract_id: c.id,
        sent_at: now.toISOString(),
      });
      if (error) continue; // 唯一键冲突=已提醒过，幂等跳过
    } catch {
      continue;
    }
    sent++;
    try {
      await svc.from("notifications").insert({
        user_id: c.customer_id,
        title: "服务档案到期提醒",
        content: `距上次【${entry.category}】已过去 ${entry.daysSince} 天，要再次约老熟人吗？可在个人中心「我的服务档案」查看并关闭提醒。`,
        type: "maintenance_due",
        link_url: "/profile",
        metadata: { contractId: c.id, category: "maintenance" },
      });
    } catch {
      /* 通知失败不回滚台账（下轮巡检见台账行不再重发） */
    }
  }
  return sent;
}
