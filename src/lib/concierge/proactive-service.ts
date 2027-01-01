/**
 * 管家主动服务层（第 3 切片，仅服务端）：灵感聚合、长期委托到期巡检、既有周期计划只读投影。
 * 隐私：简报仅取本人合同的脱敏 summary_text；服务方只输出脱敏昵称；到期只生成提案卡，
 * 绝不跳过用户确认擅自发单或扣款。六圈定位：L2 业务核心（周期委托）+ L1 触达（主动灵感）。
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { getServiceClient } from "@/lib/supabase-client";
import { listMyHouseholds } from "@/lib/household/service";
import { parseTermsObject } from "@/lib/warranty/core";
import { resolvePiiPlaintext } from "@/base/safe/pii-crypto";
import { ensurePiiKeyConfigured } from "@/lib/pii-key";
import { resolveCanonicalCategory } from "@/base/order/canonical-categories";
import { suggestPrice } from "@/base/pricing/suggest-price";
import type { TalkDraft } from "@/base/order/publish-draft";
import {
  buildConciergeIdeas,
  computeNextGoalRunAt,
  formatGoalCycleKey,
  isGoalDueForProposal,
  scrubProactiveText,
  type ConciergeIdea,
  type GoalCadence,
} from "@/base/concierge/proactive-engine";
import { ensureMainThread, insertMessageIdempotent } from "./cloud-sync";
import { loadServerHouseholdSummary } from "./server";
import type { ConciergeGoalLite, GoalDueProposalPayload, PriceSuggestionLite, RecurringPlanLite } from "./types";
type Svc = SupabaseClient;
function svcOf(svc?: Svc): Svc {
  return svc ?? getServiceClient();
}
function maskedName(pf: Record<string, unknown> | undefined): string {
  if (!pf) return "服务方";
  const nm = typeof pf.name === "string" ? pf.name.trim() : "";
  try {
    ensurePiiKeyConfigured();
    const plain = resolvePiiPlaintext(typeof pf.verification_real_name === "string" ? pf.verification_real_name : null);
    if (pf.verification_status === "approved" && plain && nm && nm === plain.trim()) return `${nm.slice(0, 1)}**`;
  } catch {
    /* 脱敏失败回落昵称原样 */
  }
  return scrubProactiveText(nm) || "服务方";
}
export interface ConciergeGoalRow {
  id: string;
  user_id: string;
  title: string;
  category: string;
  cadence: GoalCadence;
  preferred_weekday: number | null;
  preferred_time_slot: string;
  budget_yuan: number | null;
  area: string | null;
  note: string | null;
  prefer_fixed_provider: boolean;
  status: string;
  next_run_at: string;
  last_proposed_cycle: string | null;
  created_at: string;
  updated_at: string;
}
export function toGoalLite(row: ConciergeGoalRow): ConciergeGoalLite {
  const cat = resolveCanonicalCategory(row.category ?? row.title ?? "");
  return {
    id: row.id,
    title: row.title,
    category: row.category,
    categoryName: cat?.name ?? scrubProactiveText(row.category) ?? row.title,
    cadence: row.cadence,
    preferredWeekday: row.preferred_weekday ?? null,
    preferredTimeSlot: row.preferred_time_slot || "上午",
    budgetYuan: row.budget_yuan ?? null,
    area: row.area ?? null,
    note: row.note ?? null,
    preferFixedProvider: row.prefer_fixed_provider !== false,
    status: row.status === "paused" ? "paused" : "active",
    nextRunAt: row.next_run_at,
    lastProposedCycle: row.last_proposed_cycle ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
const WEEKDAY_CN = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"] as const;
export function buildGoalDraft(row: ConciergeGoalRow): TalkDraft {
  const lite = toGoalLite(row);
  const weekday = lite.preferredWeekday != null ? WEEKDAY_CN[lite.preferredWeekday] : "";
  return {
    category: lite.categoryName,
    time: `${weekday}${lite.preferredTimeSlot}`.trim(),
    area: row.area ?? "",
    budgetYuan: row.budget_yuan ?? 0,
    note: scrubProactiveText(row.note ?? "") || `按长期委托「${scrubProactiveText(row.title)}」的老习惯安排`,
  };
}
function priceLite(category: string, note: string): PriceSuggestionLite {
  const s = suggestPrice({ category, note });
  return {
    minYuan: s.minYuan,
    maxYuan: s.maxYuan,
    recommendedYuan: s.recommendedYuan,
    floorYuan: s.floorYuan,
    basis: s.basis,
    tierLabel: s.tierLabel,
  };
}
export function buildGoalProposalPayload(row: ConciergeGoalRow, cycleKey: string): GoalDueProposalPayload {
  const lite = toGoalLite(row);
  const draft = buildGoalDraft(row);
  return {
    goalId: row.id,
    title: row.title,
    category: row.category,
    categoryName: lite.categoryName,
    cadence: row.cadence,
    preferredWeekday: lite.preferredWeekday,
    preferredTimeSlot: lite.preferredTimeSlot,
    budgetYuan: row.budget_yuan ?? null,
    nextRunAt: row.next_run_at,
    preferFixedProvider: row.prefer_fixed_provider !== false,
    cycleKey,
    draft,
    priceSuggestion: priceLite(draft.category, draft.note),
  };
}
/** 灵感聚合：家庭档案 + 近期已结算（SETTLED）+ 本人简报小结 + 有效长期委托 → 动态灵感卡。 */
export async function loadUserConciergeIdeas(userId: string, svc?: Svc): Promise<ConciergeIdea[]> {
  const client = svcOf(svc);
  const householdSummary = await loadServerHouseholdSummary(userId).catch(() => ({} as Record<string, string>));
  let hasFixedProvider = false;
  try {
    const mine = await listMyHouseholds(client, userId);
    const groupIds = mine.map((h) => h.group.id);
    if (groupIds.length) {
      const { data } = await client.from("household_fixed_providers").select("provider_id").in("group_id", groupIds).limit(1);
      hasFixedProvider = !!(data && data.length > 0);
    }
  } catch {
    /* 家庭读取失败按无固定熟人降级 */
  }
  const { data: goalRows } = await client.from("concierge_goals").select("*").eq("user_id", userId).eq("status", "active").limit(20);
  const activeGoals = ((goalRows ?? []) as ConciergeGoalRow[]).map((r) => ({
    id: r.id,
    title: r.title,
    category: r.category,
    cadence: r.cadence,
    status: r.status,
  }));
  const now = new Date();
  const { data: settledRows } = await client
    .from("contracts")
    .select("id, ammo_id, terms, settled_at, provider_id, amount")
    .eq("customer_id", userId)
    .eq("fund_status", "SETTLED")
    .order("settled_at", { ascending: false })
    .limit(8);
  const settled = (settledRows ?? []) as Array<Record<string, unknown>>;
  const providerIds = [...new Set(settled.map((c) => String(c.provider_id ?? "")).filter(Boolean))];
  const profileById = new Map<string, Record<string, unknown>>();
  if (providerIds.length) {
    const { data: profs } = await client
      .from("profiles")
      .select("id, name, verification_status, verification_real_name")
      .in("id", providerIds);
    for (const pf of (profs ?? []) as Array<Record<string, unknown>>) profileById.set(String(pf.id), pf);
  }
  const recentSettled = settled.map((c) => {
    const terms = parseTermsObject(c.terms);
    const days = c.settled_at ? Math.max(0, Math.floor((now.getTime() - Date.parse(String(c.settled_at))) / 86_400_000)) : null;
    return {
      title: typeof terms.title === "string" ? terms.title : undefined,
      category:
        (typeof terms.category === "string" && terms.category ? terms.category : undefined) ??
        (typeof c.ammo_id === "string" ? c.ammo_id : undefined),
      amountYuan: typeof c.amount === "number" && c.amount > 0 ? c.amount : null,
      providerName: maskedName(profileById.get(String(c.provider_id ?? ""))),
      settledAt: typeof c.settled_at === "string" ? c.settled_at : null,
      daysSince: days,
    };
  });
  // 简报小结：只取本人合同的 safety_briefing（evidence_log payload.summary_text，已掩码）。
  let briefingSummaries: string[] = [];
  try {
    const { data: myContracts } = await client.from("contracts").select("id").eq("customer_id", userId).limit(100);
    const myIds = new Set(((myContracts ?? []) as Array<Record<string, unknown>>).map((c) => String(c.id)));
    if (myIds.size) {
      const { data: logs } = await client
        .from("evidence_log")
        .select("payload, created_at")
        .eq("event_type", "safety_briefing")
        .order("created_at", { ascending: false })
        .limit(30);
      briefingSummaries = ((logs ?? []) as Array<{ payload?: Record<string, unknown> }>)
        .filter((r) => myIds.has(String(r.payload?.contract_id ?? "")))
        .map((r) => scrubProactiveText(r.payload?.summary_text).slice(0, 300))
        .filter(Boolean)
        .slice(0, 5);
    }
  } catch {
    /* 简报读取失败按无简报降级 */
  }
  return buildConciergeIdeas({ householdSummary, briefingSummaries, recentSettled, activeGoals, hasFixedProvider, now });
}
/** 游客入门灵感：空档案走生活精选补位（跨品类通用卡）。 */
export function buildGuestIdeas(): ConciergeIdea[] {
  return buildConciergeIdeas({});
}
/** 既有周期续约计划只读投影（recurring_plans，Goals 面板分区零重复展示）。 */
export async function loadRecurringPlansLite(userId: string, svc?: Svc): Promise<RecurringPlanLite[]> {
  const client = svcOf(svc);
  const { data } = await client
    .from("recurring_plans")
    .select("id, title, category, frequency, total_cycles, completed_cycles, amount_per_cycle, next_run_at, status")
    .eq("customer_id", userId)
    .order("created_at", { ascending: false })
    .limit(20);
  return ((data ?? []) as Array<Record<string, unknown>>).map((r) => ({
    id: String(r.id),
    title: scrubProactiveText(r.title) || "周期服务",
    category: scrubProactiveText(r.category) || "服务",
    frequency: String(r.frequency ?? ""),
    totalCycles: Number(r.total_cycles ?? 0) || 0,
    completedCycles: Number(r.completed_cycles ?? 0) || 0,
    amountPerCycle: Number(r.amount_per_cycle ?? 0) || 0,
    nextRunAt: typeof r.next_run_at === "string" ? r.next_run_at : null,
    status: String(r.status ?? ""),
  }));
}
async function proposeForGoal(
  client: Svc,
  row: ConciergeGoalRow,
  mainThreadId: string,
  cycleKey: string,
): Promise<boolean> {
  const payload = buildGoalProposalPayload(row, cycleKey);
  return insertMessageIdempotent(client, {
    userId: row.user_id,
    threadId: mainThreadId,
    role: "system_event",
    content: `小肥肥按长期委托「${scrubProactiveText(row.title)}」的老习惯备好了一次委托提案，请确认后发起。`,
    cardType: "goal_due_proposal",
    cardPayload: payload,
    sourceEventKey: cycleKey,
  }).catch(() => false);
}
/** 立即发起一次：为指定长期委托立刻生成一张提案卡（trigger_now），返回卡片负载供前端直达主线。 */
export async function proposeGoalNow(userId: string, goalId: string, svc?: Svc): Promise<GoalDueProposalPayload | null> {
  const client = svcOf(svc);
  const { data } = await client.from("concierge_goals").select("*").eq("id", goalId).eq("user_id", userId).maybeSingle();
  const row = data as ConciergeGoalRow | null;
  if (!row) return null;
  const main = await ensureMainThread(client, userId);
  const cycleKey = `goal_due:${goalId}:${new Date().toISOString().slice(0, 10)}:manual:${Date.now()}`;
  const ok = await proposeForGoal(client, row, main.id, cycleKey);
  return ok ? buildGoalProposalPayload(row, cycleKey) : buildGoalProposalPayload(row, cycleKey);
}
/**
 * 到期巡检：扫描 48h 窗口内的 active 长期委托，幂等生成提案卡 + 条件推进 next_run_at + 站内提醒。
 * 并发/重复触发靠 cycleKey 唯一索引与条件更新双重防重；重复调用不重复推卡。
 */
export async function sweepDueConciergeGoals(options?: {
  userId?: string;
  svc?: Svc;
  now?: Date;
}): Promise<{ scanned: number; proposed: number; skipped: number }> {
  const client = svcOf(options?.svc);
  const now = options?.now ?? new Date();
  const horizon = new Date(now.getTime() + 48 * 3600_000).toISOString();
  let query = client
    .from("concierge_goals")
    .select("*")
    .eq("status", "active")
    .lte("next_run_at", horizon)
    .order("next_run_at", { ascending: true })
    .limit(100);
  if (options?.userId) query = query.eq("user_id", options.userId);
  const { data } = await query;
  const rows = (data ?? []) as ConciergeGoalRow[];
  const mainByUser = new Map<string, string>();
  let proposed = 0;
  let skipped = 0;
  for (const row of rows) {
    try {
      if (!isGoalDueForProposal(row, now)) {
        skipped += 1;
        continue;
      }
      const cycleKey = formatGoalCycleKey(row.id, row.next_run_at);
      let mainId = mainByUser.get(row.user_id);
      if (!mainId) {
        const main = await ensureMainThread(client, row.user_id);
        mainId = main.id;
        mainByUser.set(row.user_id, mainId);
      }
      const inserted = await proposeForGoal(client, row, mainId, cycleKey);
      // 条件推进：仅当 next_run_at 未被并发改动时更新到下一周期并记 last_proposed_cycle。
      let next = computeNextGoalRunAt({
        cadence: row.cadence,
        preferredWeekday: row.preferred_weekday,
        fromDate: row.next_run_at,
      });
      let guard = 0;
      while (next.getTime() <= now.getTime() && guard < 60) {
        next = computeNextGoalRunAt({ cadence: row.cadence, preferredWeekday: row.preferred_weekday, fromDate: next });
        guard += 1;
      }
      const { data: updated } = await client
        .from("concierge_goals")
        .update({ next_run_at: next.toISOString(), last_proposed_cycle: cycleKey, updated_at: now.toISOString() })
        .eq("id", row.id)
        .eq("next_run_at", row.next_run_at)
        .select("id");
      const advanced = !!(updated && (updated as unknown[]).length > 0);
      if (inserted && advanced) {
        proposed += 1;
        await client
          .from("notifications")
          .insert({
            user_id: row.user_id,
            title: "小肥肥周期委托已备好",
            content: `长期委托「${scrubProactiveText(row.title)}」到日子了，我已按老习惯备好提案，去管家工作台确认发起吧。`,
            type: "order",
            link_url: "/concierge",
            metadata: { category: "order", goalId: row.id, cycleKey },
          })
          .then(() => {}, () => {});
      } else {
        skipped += 1;
      }
    } catch {
      skipped += 1;
    }
  }
  return { scanned: rows.length, proposed, skipped };
}
{}