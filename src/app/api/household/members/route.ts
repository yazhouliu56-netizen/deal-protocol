import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { HouseholdError, leaveHousehold, listMembers } from "@/lib/household/service";

/** 批20 家庭成员：GET 名单（成员可见）；POST {action:'leave'} 自行退出家庭。 */
export const GET = withAuth(async (req, user) => {
  const groupId = new URL(req.url).searchParams.get("groupId");
  if (!groupId) return NextResponse.json({ error: "请指定家庭", code: "HOUSEHOLD_ID_REQUIRED" }, { status: 400 });
  const svc = getServiceClient();
  try {
    const members = await listMembers(svc, groupId, user.id);
    return NextResponse.json({ members });
  } catch (e) {
    if (e instanceof HouseholdError) return NextResponse.json({ error: e.message, code: e.code }, { status: e.status });
    return NextResponse.json({ error: "获取成员失败" }, { status: 500 });
  }
});

export const POST = withAuth(async (req, user) => {
  const body = (await req.json().catch(() => ({}))) as { accountGroupId?: unknown; action?: unknown };
  const accountGroupId = typeof body.accountGroupId === "string" ? body.accountGroupId : "";
  if (!accountGroupId) return NextResponse.json({ error: "请指定家庭", code: "HOUSEHOLD_ID_REQUIRED" }, { status: 400 });
  if (body.action !== "leave") return NextResponse.json({ error: "不支持的操作", code: "HOUSEHOLD_ACTION_INVALID" }, { status: 400 });
  const svc = getServiceClient();
  try {
    await leaveHousehold(svc, accountGroupId, user.id);
    return NextResponse.json({ ok: true });
  } catch (e) {
    if (e instanceof HouseholdError) return NextResponse.json({ error: e.message, code: e.code }, { status: e.status });
    return NextResponse.json({ error: "退出家庭失败" }, { status: 500 });
  }
});
