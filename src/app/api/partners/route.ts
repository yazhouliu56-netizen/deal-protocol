import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { createOrganization, listMyPartnerOrgs, PartnerError } from "@/lib/partner/service";
import { isPartnerOrgType } from "@/lib/partner/core";

/** 批20 热插拔合作组织：GET 我的组织（自有 leader + 活跃成员）；POST 任意人自助创建（能力勾选、推广码自动生成）。 */
export const GET = withAuth(async (_req, user) => {
  const svc = getServiceClient();
  try {
    const orgs = await listMyPartnerOrgs(svc, user.id);
    return NextResponse.json({ orgs });
  } catch (e) {
    if (e instanceof PartnerError) return NextResponse.json({ error: e.message, code: e.code }, { status: e.status });
    return NextResponse.json({ error: "获取合作组织失败" }, { status: 500 });
  }
});

export const POST = withAuth(async (req, user) => {
  const body = (await req.json().catch(() => ({}))) as { name?: unknown; orgType?: unknown; capabilities?: unknown; splitRule?: unknown };
  const name = typeof body.name === "string" ? body.name : "";
  if (!name.trim()) return NextResponse.json({ error: "请填写组织名称", code: "PARTNER_NAME_REQUIRED" }, { status: 400 });
  if (!isPartnerOrgType(body.orgType)) return NextResponse.json({ error: "组织类型不合法", code: "PARTNER_ORG_TYPE_INVALID" }, { status: 400 });
  const svc = getServiceClient();
  try {
    const org = await createOrganization(svc, user.id, {
      name,
      orgType: body.orgType,
      capabilities: body.capabilities,
      splitRule: body.splitRule && typeof body.splitRule === "object" ? (body.splitRule as Record<string, unknown>) : null,
    });
    return NextResponse.json({ org }, { status: 201 });
  } catch (e) {
    if (e instanceof PartnerError) return NextResponse.json({ error: e.message, code: e.code }, { status: e.status });
    return NextResponse.json({ error: "创建合作组织失败" }, { status: 500 });
  }
});
