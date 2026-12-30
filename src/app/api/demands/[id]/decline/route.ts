import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { maybeAdvanceWave2, recordDispatchDecline } from "@/lib/dispatch/wave-dispatch";

/**
 * 服务方拒单（第 5 批）：记录对当前波次需求的拒单信号；仅 wave1 候选计入联动——
 * Top3 全拒或全离线时经 CAS 立即提前推送第二波。非波次候选/无波次行幂等返回不误报。
 * POST /api/demands/[id]/decline {} → { ok, recorded, wave2Advanced }
 */
export const POST = withAuth(async (_req: Request, user, ...args: unknown[]) => {
  const demandId = (await (args[0] as { params: Promise<{ id: string }> }).params).id;
  const svc = getServiceClient();
  try {
    const rec = await recordDispatchDecline(svc, demandId, user.id);
    if (!rec.recorded && rec.reason !== "already_declined") {
      return NextResponse.json({ ok: true, recorded: false, reason: rec.reason, wave2Advanced: false });
    }
    const advanced = rec.reason === "already_declined" ? false : await maybeAdvanceWave2(svc, demandId);
    return NextResponse.json({ ok: true, recorded: true, wave2Advanced: advanced });
  } catch (e) {
    const message = e instanceof Error ? e.message : "decline failed";
    return NextResponse.json({ ok: false, error: message, code: "DECLINE_FAILED" }, { status: 500 });
  }
});
