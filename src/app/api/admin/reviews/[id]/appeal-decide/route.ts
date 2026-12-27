import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { isAdminProfile } from "@/lib/role";
import { REVIEW_CREDIT_DELTA } from "@/lib/review/reveal";
import { markPerfectOrder } from "@/lib/feedback/service";

/**
 * 批15 报复差评申诉裁决（管理员）：hide=屏蔽该评价并恢复内部信用；keep=维持原评。
 * 屏蔽后公开墙面与批次聚合下次生成时自动剔除（hidden_at 过滤），对外快照在下一批次刷新。
 */
export const POST = withAuth(async (req, user, ...rest: unknown[]) => {
  const reviewId = (await (rest[0] as { params: Promise<{ id: string }> }).params).id;
  const body = (await req.json().catch(() => ({}))) as { action?: unknown };
  const action = body.action;
  if (action !== "hide" && action !== "keep") {
    return NextResponse.json({ error: "action 仅支持 hide/keep" }, { status: 400 });
  }

  const svc = getServiceClient();
  const { data: profile } = await svc.from("profiles").select("role, roles").eq("id", user.id).maybeSingle();
  if (!isAdminProfile(profile as { role?: string; roles?: unknown } | null)) {
    return NextResponse.json({ error: "仅管理员可裁决申诉" }, { status: 403 });
  }

  const { data: appeal } = await svc
    .from("review_appeals")
    .select("id, status, appellant_id")
    .eq("review_id", reviewId)
    .eq("status", "pending")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  const ap = appeal as { id: string; appellant_id?: string } | null;
  if (!ap) return NextResponse.json({ error: "无待处理申诉" }, { status: 404 });

  const nowIso = new Date().toISOString();
  if (action === "hide") {
    const { data: review } = await svc
      .from("order_reviews")
      .select("id, reviewee_id, rating, credit_applied, hidden_at, contract_id")
      .eq("id", reviewId)
      .maybeSingle();
    const r = review as {
      reviewee_id?: string; rating?: number | null; credit_applied?: boolean | null; hidden_at?: string | null; contract_id?: string | null;
    } | null;
    if (!r) return NextResponse.json({ error: "评价不存在" }, { status: 404 });

    if (!r.hidden_at) {
      await svc.from("order_reviews").update({ hidden_at: nowIso }).eq("id", reviewId);
      // 恢复内部信用：已应用的评价分反向冲正（中性理由留痕）
      if (r.credit_applied && r.reviewee_id) {
        const delta = REVIEW_CREDIT_DELTA[Number(r.rating ?? 3)] ?? 0;
        if (delta !== 0) {
          const { data: prof } = await svc.from("profiles").select("credit_score").eq("id", r.reviewee_id).maybeSingle();
          const before = Number((prof as { credit_score?: number } | null)?.credit_score ?? 100);
          const restored = Math.min(100, Math.max(0, before - delta));
          await svc.from("profiles").update({ credit_score: restored }).eq("id", r.reviewee_id);
          await svc.from("credit_events").insert({
            user_id: r.reviewee_id,
            dimension: "review",
            delta: Math.round((restored - before) * 100) / 100,
            previous_score: before,
            new_score: restored,
            reason: "评价申诉复核（批次修正）",
            category: "review",
          }).then(() => {}, () => {});
        }
        await svc.from("order_reviews").update({ credit_applied: false }).eq("id", reviewId);
      }
    }
    // 批21：申诉核实服务方无责并屏蔽该评后，将该单保护为完美单，正常参与绩效分配
    if (r.contract_id) {
      await markPerfectOrder(svc, r.contract_id, { appealProtected: true, source: "appeal_protected" }).catch(() => null);
    }
    await svc.from("notifications").insert({
      user_id: ap.appellant_id,
      title: "差评申诉已处理",
      content: "您申诉的评价经复核已屏蔽，内部信用已恢复，口碑墙将在下一批次刷新。",
      type: "arbitration",
      metadata: { category: "dispute" },
    }).then(() => {}, () => {});
  }

  const { error } = await svc
    .from("review_appeals")
    .update({ status: action === "hide" ? "hidden" : "kept", decided_by: user.id, decided_at: nowIso })
    .eq("id", ap.id);
  if (error) return NextResponse.json({ error: "裁决落库失败" }, { status: 500 });
  return NextResponse.json({ ok: true, status: action === "hide" ? "hidden" : "kept" });
});
