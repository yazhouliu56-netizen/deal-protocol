import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { checkTextsCompliance, COMPLIANCE_MESSAGE } from "@/base/safe/content-compliance";
import { loadComplianceContext } from "@/lib/compliance/context";
import { listMyHouseholds } from "@/lib/household/service";
import { loadPrivateSpaceWorkspace, toSpaceLite, type ConciergeSharedSpaceRow } from "@/lib/concierge/space-service";
import { stripPotentialPiiText } from "@/base/concierge/space-projector";

export const runtime = "nodejs";

/**
 * 协办空间接口（第 4 切片，全部 withAuth）：
 * GET 私密工作台聚合；POST 生成链接（token 不可枚举）；PATCH 开关/标题；DELETE 作废链接。
 * 公开面只经 /spaces/[token] 服务端白名单投影，本接口只回本人私有数据。
 */

function str(v: unknown, max: number): string {
  return typeof v === "string" ? v.trim().slice(0, max) : "";
}

async function complianceBlock(texts: string[]): Promise<NextResponse | null> {
  const comp = checkTextsCompliance(texts, { ...(await loadComplianceContext()), category: null });
  if (comp.tier !== "hard") return null;
  return NextResponse.json(
    { error: COMPLIANCE_MESSAGE, code: "COMPLIANCE_BLOCKED", tier: comp.tier, reasons: comp.reasons },
    { status: 400 },
  );
}

export const GET = withAuth(async (_req, user) => {
  const svc = getServiceClient();
  const workspace = await loadPrivateSpaceWorkspace(user.id, svc).catch(() => null);
  if (!workspace) return NextResponse.json({ error: "家庭空间读取失败" }, { status: 500 });
  return NextResponse.json({ workspace });
});

export const POST = withAuth(async (req, user) => {
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const title = stripPotentialPiiText(str(body.title, 60)) || "我们家的生活协办空间";
  const blocked = await complianceBlock([title]);
  if (blocked) return blocked;

  const svc = getServiceClient();
  const mine = await listMyHouseholds(svc, user.id).catch(() => []);
  const householdGroupId = mine[0]?.group.id ?? null;
  const shareToken = randomBytes(18).toString("base64url");
  const { data, error } = await svc
    .from("concierge_shared_spaces")
    .insert({
      user_id: user.id,
      household_group_id: householdGroupId,
      share_token: shareToken,
      title,
      butler_name: "小肥肥",
      include_upcoming_goals: body.includeUpcomingGoals !== false,
      include_active_progress: body.includeActiveProgress !== false,
      include_impact_stats: body.includeImpactStats !== false,
      status: "active",
    })
    .select("*")
    .single();
  if (error || !data) return NextResponse.json({ error: "共享链接生成失败，请稍后再试" }, { status: 500 });
  return NextResponse.json({ space: toSpaceLite(data as ConciergeSharedSpaceRow) }, { status: 201 });
});

export const PATCH = withAuth(async (req, user) => {
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const spaceId = str(body.spaceId, 80);
  if (!spaceId) return NextResponse.json({ reason: "没指定要调整的共享空间", code: "SPACE_ID_REQUIRED" }, { status: 400 });

  const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (typeof body.title === "string") {
    const title = stripPotentialPiiText(str(body.title, 60));
    if (!title) return NextResponse.json({ reason: "标题不能为空", code: "SPACE_TITLE_REQUIRED" }, { status: 400 });
    const blocked = await complianceBlock([title]);
    if (blocked) return blocked;
    patch.title = title;
  }
  if (typeof body.includeUpcomingGoals === "boolean") patch.include_upcoming_goals = body.includeUpcomingGoals;
  if (typeof body.includeActiveProgress === "boolean") patch.include_active_progress = body.includeActiveProgress;
  if (typeof body.includeImpactStats === "boolean") patch.include_impact_stats = body.includeImpactStats;
  if (Object.keys(patch).length <= 1) return NextResponse.json({ ok: true });

  const svc = getServiceClient();
  const { data, error } = await svc
    .from("concierge_shared_spaces")
    .update(patch)
    .eq("id", spaceId)
    .eq("user_id", user.id)
    .select("*")
    .single();
  if (error || !data) return NextResponse.json({ error: "共享空间更新失败" }, { status: 500 });
  return NextResponse.json({ ok: true, space: toSpaceLite(data as ConciergeSharedSpaceRow) });
});

export const DELETE = withAuth(async (req, user) => {
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const spaceId = str(body.spaceId, 80);
  if (!spaceId) return NextResponse.json({ reason: "没指定要作废的共享空间", code: "SPACE_ID_REQUIRED" }, { status: 400 });
  const svc = getServiceClient();
  const { error } = await svc
    .from("concierge_shared_spaces")
    .update({ status: "revoked", updated_at: new Date().toISOString() })
    .eq("id", spaceId)
    .eq("user_id", user.id);
  if (error) return NextResponse.json({ error: "作废失败，请稍后再试" }, { status: 500 });
  return NextResponse.json({ ok: true });
});
