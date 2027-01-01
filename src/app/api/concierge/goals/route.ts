import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { checkTextsCompliance, COMPLIANCE_MESSAGE } from "@/base/safe/content-compliance";
import { loadComplianceContext } from "@/lib/compliance/context";
import { computeNextGoalRunAt, type GoalCadence } from "@/base/concierge/proactive-engine";
import {
  loadRecurringPlansLite,
  proposeGoalNow,
  toGoalLite,
  type ConciergeGoalRow,
} from "@/lib/concierge/proactive-service";

export const runtime = "nodejs";

/**
 * 长期周期委托接口（第 3 切片，全部 withAuth）：
 * GET 列表（附只读 recurring_plans）；POST 建单；PATCH pause/resume/trigger_now/skip_cycle；DELETE 删除。
 * 输入经合规前置检查；到期提案只生成卡片，绝不自动发单。
 */

const CADENCES: GoalCadence[] = ["weekly", "biweekly", "monthly", "quarterly"];

function str(v: unknown, max: number): string {
  return typeof v === "string" ? v.trim().slice(0, max) : "";
}

function weekdayOf(v: unknown): number | null {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isInteger(n) && n >= 0 && n <= 6 ? n : null;
}

function budgetOf(v: unknown): number | null {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : null;
}

export const GET = withAuth(async (_req, user) => {
  const svc = getServiceClient();
  const { data, error } = await svc
    .from("concierge_goals")
    .select("*")
    .eq("user_id", user.id)
    .order("updated_at", { ascending: false })
    .limit(50);
  if (error) return NextResponse.json({ error: "长期委托读取失败" }, { status: 500 });
  const goals = ((data ?? []) as ConciergeGoalRow[]).map(toGoalLite);
  const recurringPlans = await loadRecurringPlansLite(user.id, svc).catch(() => []);
  return NextResponse.json({ goals, recurringPlans });
});

export const POST = withAuth(async (req, user) => {
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const title = str(body.title, 60);
  const category = str(body.category, 60);
  const cadence = CADENCES.includes(body.cadence as GoalCadence) ? (body.cadence as GoalCadence) : "weekly";
  if (!title || !category) {
    return NextResponse.json({ reason: "标题和品类都填一下，我好按老习惯为您备办", code: "GOAL_FIELDS_REQUIRED" }, { status: 400 });
  }
  const preferredTimeSlot = str(body.preferredTimeSlot, 10) || "上午";
  const area = str(body.area, 60) || null;
  const note = str(body.note, 300) || null;

  const comp = checkTextsCompliance([title, area ?? "", note ?? ""], { ...(await loadComplianceContext()), category: null });
  if (comp.tier === "hard") {
    return NextResponse.json({ error: COMPLIANCE_MESSAGE, code: "COMPLIANCE_BLOCKED", tier: comp.tier, reasons: comp.reasons }, { status: 400 });
  }

  const svc = getServiceClient();
  const now = new Date();
  const nextRunAt = computeNextGoalRunAt({ cadence, preferredWeekday: weekdayOf(body.preferredWeekday), fromDate: now });
  const { data, error } = await svc
    .from("concierge_goals")
    .insert({
      user_id: user.id,
      title,
      category,
      cadence,
      preferred_weekday: weekdayOf(body.preferredWeekday),
      preferred_time_slot: allowedSlot(preferredTimeSlot),
      budget_yuan: budgetOf(body.budgetYuan),
      area,
      note,
      prefer_fixed_provider: body.preferFixedProvider !== false,
      status: "active",
      next_run_at: nextRunAt.toISOString(),
    })
    .select("*")
    .single();
  if (error || !data) return NextResponse.json({ error: "长期委托保存失败，请稍后再试" }, { status: 500 });
  return NextResponse.json({ goal: toGoalLite(data as ConciergeGoalRow) }, { status: 201 });
});

function allowedSlot(v: string): string {
  return ["上午", "中午", "下午", "晚上", "早上"].includes(v) ? v : "上午";
}

type PatchAction = "pause" | "resume" | "trigger_now" | "skip_cycle";

export const PATCH = withAuth(async (req, user) => {
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const id = str(body.id, 80);
  const action = str(body.action, 30) as PatchAction;
  if (!id || !["pause", "resume", "trigger_now", "skip_cycle"].includes(action)) {
    return NextResponse.json({ reason: "没说清要对这条长期委托做什么", code: "GOAL_ACTION_INVALID" }, { status: 400 });
  }
  const svc = getServiceClient();
  const { data: row } = await svc.from("concierge_goals").select("*").eq("id", id).eq("user_id", user.id).maybeSingle();
  const goal = row as ConciergeGoalRow | null;
  if (!goal) return NextResponse.json({ reason: "没找到这条长期委托", code: "GOAL_NOT_FOUND" }, { status: 404 });

  if (action === "trigger_now") {
    const proposal = await proposeGoalNow(user.id, id, svc).catch(() => null);
    if (!proposal) return NextResponse.json({ error: "提案生成失败，请稍后再试" }, { status: 500 });
    return NextResponse.json({ ok: true, proposal });
  }

  const nowIso = new Date().toISOString();
  const patch: Record<string, unknown> = { updated_at: nowIso };
  if (action === "pause") patch.status = "paused";
  else if (action === "resume") patch.status = "active";
  else if (action === "skip_cycle") {
    patch.next_run_at = computeNextGoalRunAt({
      cadence: goal.cadence,
      preferredWeekday: goal.preferred_weekday,
      fromDate: goal.next_run_at,
    }).toISOString();
  }
  const { data: updated, error } = await svc
    .from("concierge_goals")
    .update(patch)
    .eq("id", id)
    .eq("user_id", user.id)
    .select("*")
    .single();
  if (error || !updated) return NextResponse.json({ error: "长期委托更新失败" }, { status: 500 });
  return NextResponse.json({ ok: true, goal: toGoalLite(updated as ConciergeGoalRow) });
});

export const DELETE = withAuth(async (req, user) => {
  const url = new URL(req.url);
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const id = str(body.id, 80) || str(url.searchParams.get("id"), 80);
  if (!id) return NextResponse.json({ reason: "没指定要删的长期委托", code: "GOAL_ID_REQUIRED" }, { status: 400 });
  const svc = getServiceClient();
  const { error } = await svc.from("concierge_goals").delete().eq("id", id).eq("user_id", user.id);
  if (error) return NextResponse.json({ error: "删除失败，请稍后再试" }, { status: 500 });
  return NextResponse.json({ ok: true });
});
