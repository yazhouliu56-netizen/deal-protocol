import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { getEvidenceAccess, RemoteError } from "@/lib/remote/service";
import { isAdminProfile } from "@/lib/role";

/** 批21 证据访问态（当事方/家庭授权成员/管理员）：纯线上水印锁/原文件解锁 + 免费修改剩余次数。 */
export const GET = withAuth(async (_req: Request, user, ...args: unknown[]) => {
  const contractId = (await (args[0] as { params: Promise<{ id: string }> }).params).id;
  try {
    const svc = getServiceClient();
    const { data: profile } = await svc.from("profiles").select("role, roles").eq("id", user.id).single();
    const isAdmin = isAdminProfile(profile);
    return NextResponse.json(await getEvidenceAccess(svc, contractId, user.id, { isAdmin }));
  } catch (e) {
    if (e instanceof RemoteError) return NextResponse.json({ error: e.message, code: e.code }, { status: e.status });
    throw e;
  }
});
