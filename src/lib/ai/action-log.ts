import type { SupabaseClient } from "@supabase/supabase-js";

type Svc = SupabaseClient;

/**
 * 批19A AI 动作留痕（ai_action_logs）：记录关键 AI 动作的耗时与采纳情况，
 * 供 /admin/dashboard 汇总与后续效果复盘。best-effort：写入失败绝不阻断主链路（宪法 #10）；
 * metadata 只存结构化指标（计数/分数/时长），绝不存用户原文与 PII。
 */
export type AiActionType =
  | "interpret"
  | "pricing_estimate"
  | "cert_ai_check"
  | "compliance_ai_review"
  | "dispute_mediation"
  | "skills_audit"
  | "vision_inspect";

export interface AiActionLogEntry {
  actionType: AiActionType | string;
  actorUserId?: string | null;
  contractId?: string | null;
  demandId?: string | null;
  status?: string | null;
  durationMs?: number | null;
  adopted?: boolean | null;
  metadata?: Record<string, unknown>;
}

export async function logAiAction(svc: Svc, entry: AiActionLogEntry): Promise<void> {
  try {
    await svc.from("ai_action_logs").insert({
      action_type: entry.actionType,
      actor_user_id: entry.actorUserId ?? null,
      contract_id: entry.contractId ?? null,
      demand_id: entry.demandId ?? null,
      status: entry.status ?? null,
      duration_ms:
        typeof entry.durationMs === "number" && Number.isFinite(entry.durationMs)
          ? Math.max(0, Math.round(entry.durationMs))
          : null,
      adopted: entry.adopted ?? null,
      metadata: entry.metadata ?? {},
    });
  } catch {
    /* 留痕失败不阻断业务（#10） */
  }
}

/** 管理端汇总：近 N 天按动作类型计数 / 平均耗时 / 采纳率（adopted 非 null 行口径）。 */
export interface AiActionSummaryRow {
  actionType: string;
  count: number;
  avgDurationMs: number | null;
  adoptionRate: number | null;
}

export async function loadAiActionSummary(
  svc: Svc,
  days: number = 7,
  nowMs: number = Date.now(),
): Promise<AiActionSummaryRow[]> {
  const since = new Date(nowMs - days * 86_400_000).toISOString();
  const { data } = await svc
    .from("ai_action_logs")
    .select("action_type, duration_ms, adopted")
    .gte("created_at", since)
    .order("created_at", { ascending: false })
    .limit(5000);
  const rows = (data ?? []) as Array<{ action_type: string; duration_ms: number | null; adopted: boolean | null }>;
  const byType = new Map<string, { count: number; durSum: number; durN: number; adoptedYes: number; adoptedN: number }>();
  for (const r of rows) {
    const cur = byType.get(r.action_type) ?? { count: 0, durSum: 0, durN: 0, adoptedYes: 0, adoptedN: 0 };
    cur.count += 1;
    if (typeof r.duration_ms === "number" && Number.isFinite(r.duration_ms)) {
      cur.durSum += r.duration_ms;
      cur.durN += 1;
    }
    if (r.adopted === true || r.adopted === false) {
      cur.adoptedN += 1;
      if (r.adopted === true) cur.adoptedYes += 1;
    }
    byType.set(r.action_type, cur);
  }
  return [...byType.entries()]
    .map(([actionType, v]) => ({
      actionType,
      count: v.count,
      avgDurationMs: v.durN > 0 ? Math.round(v.durSum / v.durN) : null,
      adoptionRate: v.adoptedN > 0 ? Math.round((v.adoptedYes / v.adoptedN) * 100) : null,
    }))
    .sort((a, b) => b.count - a.count);
}
