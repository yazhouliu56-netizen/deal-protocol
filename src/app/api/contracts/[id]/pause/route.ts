import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { isAdminProfile } from "@/lib/role";
import { pauseOrResumeContract, RemoteError } from "@/lib/remote/service";

/**
 * 批21 温和安灯暂停（全站重整第3批硬化）：{action:"pause",reason,photoUrl?} / {action:"resume"}。
 * 发起人恢复只登记请求，须对方确认或管理员恢复；管理员经唯一权威 isAdminProfile 判定。
 */
export const POST = withAuth(async (req: Request, user, ...args: unknown[]) => {
  const contractId = (await (args[0] as { params: Promise<{ id: string }> }).params).id;
  const body = (await req.json().catch(() => ({}))) as { action?: unknown; reason?: unknown; photoUrl?: unknown };
  const action = body.action === "resume" ? "resume" : body.action === "pause" ? "pause" : null;
  if (!action) return NextResponse.json({ error: "action 仅支持 pause/resume" }, { status: 400 });
  const svc = getServiceClient();
  const { data: profile } = await svc.from("profiles").select("role, roles").eq("id", user.id).maybeSingle();
  const isAdmin = isAdminProfile(profile as { role?: string; roles?: unknown } | null);
  try {
    const res = await pauseOrResumeContract(svc, contractId, user.id, action, {
      reason: typeof body.reason === "string" ? body.reason : undefined,
      photoUrl: typeof body.photoUrl === "string" ? body.photoUrl : null,
      isAdmin,
    });
    return NextResponse.json({ ok: true, ...res });
  } catch (e) {
    if (e instanceof RemoteError) return NextResponse.json({ error: e.message, code: e.code }, { status: e.status });
    throw e;
  }
});
