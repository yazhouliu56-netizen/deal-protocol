import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { pauseOrResumeContract, RemoteError } from "@/lib/remote/service";

/** 批21 温和安灯暂停：{action:"pause",reason,photoUrl?} / {action:"resume"}（HELD 期当事双方）。 */
export const POST = withAuth(async (req: Request, user, ...args: unknown[]) => {
  const contractId = (await (args[0] as { params: Promise<{ id: string }> }).params).id;
  const body = (await req.json().catch(() => ({}))) as { action?: unknown; reason?: unknown; photoUrl?: unknown };
  const action = body.action === "resume" ? "resume" : body.action === "pause" ? "pause" : null;
  if (!action) return NextResponse.json({ error: "action 仅支持 pause/resume" }, { status: 400 });
  try {
    const res = await pauseOrResumeContract(getServiceClient(), contractId, user.id, action, {
      reason: typeof body.reason === "string" ? body.reason : undefined,
      photoUrl: typeof body.photoUrl === "string" ? body.photoUrl : null,
    });
    return NextResponse.json({ ok: true, ...res });
  } catch (e) {
    if (e instanceof RemoteError) return NextResponse.json({ error: e.message, code: e.code }, { status: e.status });
    throw e;
  }
});
