import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { addFixedProvider, HouseholdError, listFixedProviders, removeFixedProvider } from "@/lib/household/service";

/** 批20 家庭严选固定服务人员（共享收藏 + 优先排班标记；大厅/周期单匹配置顶数据源）。 */
export const GET = withAuth(async (req, user) => {
  const groupId = new URL(req.url).searchParams.get("groupId");
  if (!groupId) return NextResponse.json({ error: "请指定家庭", code: "HOUSEHOLD_ID_REQUIRED" }, { status: 400 });
  const svc = getServiceClient();
  try {
    const providers = await listFixedProviders(svc, groupId, user.id);
    return NextResponse.json({ providers });
  } catch (e) {
    if (e instanceof HouseholdError) return NextResponse.json({ error: e.message, code: e.code }, { status: e.status });
    return NextResponse.json({ error: "获取固定服务人员失败" }, { status: 500 });
  }
});

export const POST = withAuth(async (req, user) => {
  const body = (await req.json().catch(() => ({}))) as { accountGroupId?: unknown; providerId?: unknown; note?: unknown; isPriority?: unknown };
  const accountGroupId = typeof body.accountGroupId === "string" ? body.accountGroupId : "";
  const providerId = typeof body.providerId === "string" ? body.providerId : "";
  if (!accountGroupId || !providerId) return NextResponse.json({ error: "请指定家庭与服务人员", code: "FIXED_PROVIDER_INVALID" }, { status: 400 });
  const svc = getServiceClient();
  try {
    const provider = await addFixedProvider(svc, accountGroupId, user.id, providerId, {
      note: typeof body.note === "string" ? body.note : undefined,
      isPriority: body.isPriority === true,
    });
    return NextResponse.json({ provider });
  } catch (e) {
    if (e instanceof HouseholdError) return NextResponse.json({ error: e.message, code: e.code }, { status: e.status });
    return NextResponse.json({ error: "添加固定服务人员失败" }, { status: 500 });
  }
});

export const DELETE = withAuth(async (req, user) => {
  const body = (await req.json().catch(() => ({}))) as { accountGroupId?: unknown; providerId?: unknown };
  const accountGroupId = typeof body.accountGroupId === "string" ? body.accountGroupId : "";
  const providerId = typeof body.providerId === "string" ? body.providerId : "";
  if (!accountGroupId || !providerId) return NextResponse.json({ error: "请指定家庭与服务人员", code: "FIXED_PROVIDER_INVALID" }, { status: 400 });
  const svc = getServiceClient();
  try {
    await removeFixedProvider(svc, accountGroupId, user.id, providerId);
    return NextResponse.json({ ok: true });
  } catch (e) {
    if (e instanceof HouseholdError) return NextResponse.json({ error: e.message, code: e.code }, { status: e.status });
    return NextResponse.json({ error: "移除固定服务人员失败" }, { status: 500 });
  }
});
