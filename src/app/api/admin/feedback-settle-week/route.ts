import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { isAdminProfile } from "@/lib/role";
import { settleDemandFeedbackWeek, settleSupplyPerfWeek } from "@/lib/feedback/service";
import { weekOfMs } from "@/lib/feedback/core";

/**
 * 批21 周结手动/测试触发端点（管理员）：供给侧当周全优绩效池分配 + 需求侧满 72h 助力发放。
 * 生产周结由 cron check-timeouts?scope=weekly 每周一执行（结上周池）；本端点默认结当前周供测试与补结。
 */
export const POST = withAuth(async (req: Request, user, ...args: unknown[]) => {
  void args;
  const svc = getServiceClient();
  const { data: profile } = await svc.from("profiles").select("role, roles").eq("id", user.id).maybeSingle();
  if (!isAdminProfile(profile as { role?: string; roles?: unknown } | null)) {
    return NextResponse.json({ error: "仅管理员可触发周结" }, { status: 403 });
  }
  const body = (await req.json().catch(() => ({}))) as { weekOf?: unknown };
  const weekOf = typeof body.weekOf === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.weekOf)
    ? body.weekOf
    : weekOfMs(Date.now());
  const perf = await settleSupplyPerfWeek(svc, weekOf);
  const demand = await settleDemandFeedbackWeek(svc, Date.now());
  return NextResponse.json({ ok: true, perf, demand });
});
