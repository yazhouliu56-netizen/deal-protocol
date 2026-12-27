import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { agreeSplit, leaveOrganization, listOrgMembers, PartnerError } from "@/lib/partner/service";

/**
 * 批20 合作组织成员：
 * - GET ?orgId= 活跃成员名单（成员可见）；
 * - POST {action:'agree', orgId, pct} 队员电子确认内部分配比例（≤15%）；
 * - POST {action:'leave', orgId} 队员随时退出团队恢复单体接单。
 */
export const GET = withAuth(async (req, user) => {
  const orgId = new URL(req.url).searchParams.get("orgId");
  if (!orgId) return NextResponse.json({ error: "请指定合作组织", code: "PARTNER_ORG_ID_REQUIRED" }, { status: 400 });
  const svc = getServiceClient();
  try {
    const members = await listOrgMembers(svc, orgId, user.id);
    return NextResponse.json({ members });
  } catch (e) {
    if (e instanceof PartnerError) return NextResponse.json({ error: e.message, code: e.code }, { status: e.status });
    return NextResponse.json({ error: "获取成员失败" }, { status: 500 });
  }
});

export const POST = withAuth(async (req, user) => {
  const body = (await req.json().catch(() => ({}))) as { orgId?: unknown; action?: unknown; pct?: unknown };
  const orgId = typeof body.orgId === "string" ? body.orgId : "";
  if (!orgId) return NextResponse.json({ error: "请指定合作组织", code: "PARTNER_ORG_ID_REQUIRED" }, { status: 400 });
  const svc = getServiceClient();
  try {
    if (body.action === "agree") {
      const agreed = await agreeSplit(svc, orgId, user.id, body.pct);
      return NextResponse.json({ ok: true, agreedSplitPct: agreed.agreedSplitPct, agreedAt: agreed.agreedAt });
    }
    if (body.action === "leave") {
      await leaveOrganization(svc, orgId, user.id);
      return NextResponse.json({ ok: true });
    }
    return NextResponse.json({ error: "不支持的操作", code: "PARTNER_ACTION_INVALID" }, { status: 400 });
  } catch (e) {
    if (e instanceof PartnerError) return NextResponse.json({ error: e.message, code: e.code }, { status: e.status });
    return NextResponse.json({ error: "操作失败" }, { status: 500 });
  }
});
