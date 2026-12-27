import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { HouseholdError, listMyHouseholds, updateSharedAssets } from "@/lib/household/service";

/** 批20 家庭共享常备信息：PUT 更新（白名单清洗，成员限定）；GET 读取本家庭共享资产。 */
export const PUT = withAuth(async (req, user) => {
  const body = (await req.json().catch(() => ({}))) as { accountGroupId?: unknown; sharedAssets?: unknown };
  const accountGroupId = typeof body.accountGroupId === "string" ? body.accountGroupId : "";
  if (!accountGroupId) return NextResponse.json({ error: "请指定家庭", code: "HOUSEHOLD_ID_REQUIRED" }, { status: 400 });
  const svc = getServiceClient();
  try {
    const sharedAssets = await updateSharedAssets(svc, accountGroupId, user.id, body.sharedAssets);
    return NextResponse.json({ sharedAssets });
  } catch (e) {
    if (e instanceof HouseholdError) return NextResponse.json({ error: e.message, code: e.code }, { status: e.status });
    return NextResponse.json({ error: "共享信息更新失败" }, { status: 500 });
  }
});

export const GET = withAuth(async (req, user) => {
  const groupId = new URL(req.url).searchParams.get("groupId");
  if (!groupId) return NextResponse.json({ error: "请指定家庭", code: "HOUSEHOLD_ID_REQUIRED" }, { status: 400 });
  const svc = getServiceClient();
  try {
    const mine = await listMyHouseholds(svc, user.id);
    const found = mine.find((h) => h.group.id === groupId);
    if (!found) return NextResponse.json({ error: "你不是该家庭成员", code: "HOUSEHOLD_NOT_MEMBER" }, { status: 403 });
    return NextResponse.json({ group: found.group, sharedAssets: found.group.shared_assets ?? {} });
  } catch (e) {
    if (e instanceof HouseholdError) return NextResponse.json({ error: e.message, code: e.code }, { status: e.status });
    return NextResponse.json({ error: "获取共享信息失败" }, { status: 500 });
  }
});
