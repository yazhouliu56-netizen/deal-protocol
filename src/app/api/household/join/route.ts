import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { isHouseholdRole } from "@/lib/household/core";
import { HouseholdError, joinHouseholdByInviteCode } from "@/lib/household/service";

/** 批20 家庭邀请码加入（≤5 人；已成员重复加入幂等）。 */
export const POST = withAuth(async (req, user) => {
  const body = (await req.json().catch(() => ({}))) as { inviteCode?: unknown; role?: unknown };
  const inviteCode = typeof body.inviteCode === "string" ? body.inviteCode : "";
  if (!inviteCode) return NextResponse.json({ error: "请填写家庭邀请码", code: "HOUSEHOLD_CODE_REQUIRED" }, { status: 400 });
  const role = isHouseholdRole(body.role) ? body.role : "elder_member";
  const svc = getServiceClient();
  try {
    const result = await joinHouseholdByInviteCode(svc, user.id, inviteCode, role);
    return NextResponse.json({ group: result.group, member: result.member, alreadyMember: result.alreadyMember });
  } catch (e) {
    if (e instanceof HouseholdError) return NextResponse.json({ error: e.message, code: e.code }, { status: e.status });
    return NextResponse.json({ error: "加入家庭失败" }, { status: 500 });
  }
});
