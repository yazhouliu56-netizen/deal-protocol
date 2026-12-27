import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { isHouseholdRole } from "@/lib/household/core";
import { HouseholdError, inviteByPhone } from "@/lib/household/service";

/** 批20 手机号邀请：代付/共同管理员按手机号查找注册用户直接入组（服务端解析，不回显号码）。 */
export const POST = withAuth(async (req, user) => {
  const body = (await req.json().catch(() => ({}))) as { accountGroupId?: unknown; phone?: unknown; role?: unknown };
  const accountGroupId = typeof body.accountGroupId === "string" ? body.accountGroupId : "";
  const phone = typeof body.phone === "string" ? body.phone : "";
  if (!accountGroupId) return NextResponse.json({ error: "请指定家庭", code: "HOUSEHOLD_ID_REQUIRED" }, { status: 400 });
  if (!phone) return NextResponse.json({ error: "请填写受邀成员手机号", code: "HOUSEHOLD_PHONE_REQUIRED" }, { status: 400 });
  const role = isHouseholdRole(body.role) ? body.role : "elder_member";
  const svc = getServiceClient();
  try {
    const result = await inviteByPhone(svc, accountGroupId, user.id, phone, role);
    return NextResponse.json({ userId: result.userId, alreadyMember: result.alreadyMember });
  } catch (e) {
    if (e instanceof HouseholdError) return NextResponse.json({ error: e.message, code: e.code }, { status: e.status });
    return NextResponse.json({ error: "邀请失败" }, { status: 500 });
  }
});
