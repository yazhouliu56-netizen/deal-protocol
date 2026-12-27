import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { isHouseholdRole } from "@/lib/household/core";
import { HouseholdError, leaveHousehold, listMembers, removeMember, updateMemberRole } from "@/lib/household/service";

/**
 * 批20 家庭成员：
 * - GET ?groupId= 名单（成员可见）；
 * - POST {action:'leave'} 自行退出；
 * - POST {action:'role', targetUserId, role} 代付管理员调整角色（户主代付/长辈成员/协同人）；
 * - POST {action:'remove', targetUserId} 代付管理员移除成员。
 */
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
  const body = (await req.json().catch(() => ({}))) as {
    accountGroupId?: unknown; action?: unknown; targetUserId?: unknown; role?: unknown;
  };
  const accountGroupId = typeof body.accountGroupId === "string" ? body.accountGroupId : "";
  if (!accountGroupId) return NextResponse.json({ error: "请指定家庭", code: "HOUSEHOLD_ID_REQUIRED" }, { status: 400 });
  const svc = getServiceClient();
  try {
    if (body.action === "leave") {
      await leaveHousehold(svc, accountGroupId, user.id);
      return NextResponse.json({ ok: true });
    }
    if (body.action === "role") {
      const targetUserId = typeof body.targetUserId === "string" ? body.targetUserId : "";
      if (!targetUserId) return NextResponse.json({ error: "请指定要调整的成员", code: "HOUSEHOLD_MEMBER_REQUIRED" }, { status: 400 });
      if (!isHouseholdRole(body.role)) return NextResponse.json({ error: "家庭角色不合法", code: "HOUSEHOLD_ROLE_INVALID" }, { status: 400 });
      const member = await updateMemberRole(svc, accountGroupId, user.id, targetUserId, body.role);
      return NextResponse.json({ ok: true, member });
    }
    if (body.action === "remove") {
      const targetUserId = typeof body.targetUserId === "string" ? body.targetUserId : "";
      if (!targetUserId) return NextResponse.json({ error: "请指定要移除的成员", code: "HOUSEHOLD_MEMBER_REQUIRED" }, { status: 400 });
      await removeMember(svc, accountGroupId, user.id, targetUserId);
      return NextResponse.json({ ok: true });
    }
    return NextResponse.json({ error: "不支持的操作", code: "HOUSEHOLD_ACTION_INVALID" }, { status: 400 });
  } catch (e) {
    if (e instanceof HouseholdError) return NextResponse.json({ error: e.message, code: e.code }, { status: e.status });
    return NextResponse.json({ error: "家庭成员操作失败" }, { status: 500 });
  }
});
