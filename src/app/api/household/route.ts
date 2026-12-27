import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { createHousehold, HouseholdError, listMyHouseholds } from "@/lib/household/service";

/** 批20 家庭空间：GET 我的家庭（无家庭时空列表，个人工作流零感知）；POST 创建家庭（创建者=payer_admin）。 */
export const GET = withAuth(async (_req, user) => {
  const svc = getServiceClient();
  try {
    const households = await listMyHouseholds(svc, user.id);
    return NextResponse.json({ households });
  } catch (e) {
    if (e instanceof HouseholdError) return NextResponse.json({ error: e.message, code: e.code }, { status: e.status });
    return NextResponse.json({ error: "获取家庭失败" }, { status: 500 });
  }
});

export const POST = withAuth(async (req, user) => {
  const body = (await req.json().catch(() => ({}))) as { name?: unknown };
  const svc = getServiceClient();
  try {
    const group = await createHousehold(svc, user.id, {
      name: typeof body.name === "string" ? body.name : undefined,
    });
    return NextResponse.json({ group }, { status: 201 });
  } catch (e) {
    if (e instanceof HouseholdError) return NextResponse.json({ error: e.message, code: e.code }, { status: e.status });
    return NextResponse.json({ error: "创建家庭失败" }, { status: 500 });
  }
});
