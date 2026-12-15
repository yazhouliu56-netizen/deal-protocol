import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { listMyBlockedIds } from "@/lib/safety/blocks";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * 批15 拉黑管理：GET 我的黑名单（带对方公开昵称）/ POST 拉黑 / DELETE 取消拉黑。
 * 拉黑即时联动：门牌隐藏、聊天锁死、matcher/大厅/报价/复约双向屏蔽（各入口共用 isBlockedEither）。
 */
export const GET = withAuth(async (_req, user) => {
  const svc = getServiceClient();
  const ids = await listMyBlockedIds(svc, user.id);
  if (ids.length === 0) return NextResponse.json({ blocks: [] });
  const { data: profs } = await svc.from("profiles").select("id, name, credit_score").in("id", ids);
  const byId = new Map(((profs ?? []) as Array<{ id: string; name?: string | null; credit_score?: number | null }>).map((p) => [String(p.id), p]));
  return NextResponse.json({
    blocks: ids.map((blockedId) => ({
      blockedId,
      blockedName: byId.get(blockedId)?.name ?? "已拉黑用户",
      creditScore: byId.get(blockedId)?.credit_score ?? null,
    })),
  });
});

export const POST = withAuth(async (req, user) => {
  const body = (await req.json().catch(() => ({}))) as { blockedId?: unknown };
  const blockedId = typeof body.blockedId === "string" ? body.blockedId : "";
  if (!UUID_RE.test(blockedId)) {
    return NextResponse.json({ error: "blockedId 不合法" }, { status: 400 });
  }
  if (blockedId === user.id) {
    return NextResponse.json({ error: "不能拉黑自己" }, { status: 400 });
  }
  const svc = getServiceClient();
  const { data: target } = await svc.from("profiles").select("id").eq("id", blockedId).maybeSingle();
  if (!target) return NextResponse.json({ error: "对方用户不存在" }, { status: 404 });

  const { error } = await svc
    .from("user_blocks")
    .upsert({ blocker_id: user.id, blocked_id: blockedId }, { onConflict: "blocker_id,blocked_id", ignoreDuplicates: true });
  if (error) return NextResponse.json({ error: "拉黑失败，请稍后重试" }, { status: 500 });

  // 收藏关系双向清理：拉黑后不再复约推荐（快捷复约链路一并屏蔽）
  await svc.from("favorite_providers").delete().eq("user_id", user.id).eq("provider_id", blockedId).then(() => {}, () => {});
  await svc.from("favorite_providers").delete().eq("user_id", blockedId).eq("provider_id", user.id).then(() => {}, () => {});

  // 报复监测留痕（批15 激活 review-privacy 风控口径的入口信号）：近 30 天内收到对方 ≤2★ 后拉黑记 metric
  try {
    const sinceIso = new Date(Date.now() - 30 * 24 * 3600_000).toISOString();
    const { data: badReviews } = await svc
      .from("order_reviews")
      .select("id")
      .eq("reviewer_id", blockedId)
      .eq("reviewee_id", user.id)
      .lte("rating", 2)
      .gte("created_at", sinceIso)
      .limit(5);
    if ((badReviews ?? []).length > 0) {
      await svc.from("metric_events").insert({
        name: "risk.retaliation_suspected",
        value: (badReviews ?? []).length,
        tags: { blocker: user.id.slice(0, 8), blocked: blockedId.slice(0, 8) },
      }).then(() => {}, () => {});
    }
  } catch {
    /* 监测留痕失败不阻断拉黑本身 */
  }

  return NextResponse.json({ ok: true });
});

export const DELETE = withAuth(async (req, user) => {
  const blockedId = new URL(req.url).searchParams.get("blockedId") ?? "";
  if (!UUID_RE.test(blockedId)) {
    return NextResponse.json({ error: "blockedId 不合法" }, { status: 400 });
  }
  const svc = getServiceClient();
  const { error } = await svc.from("user_blocks").delete().eq("blocker_id", user.id).eq("blocked_id", blockedId);
  if (error) return NextResponse.json({ error: "取消拉黑失败" }, { status: 500 });
  return NextResponse.json({ ok: true });
});
