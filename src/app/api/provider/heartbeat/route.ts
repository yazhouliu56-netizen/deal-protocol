import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";

/**
 * 批13 服务方在线心跳：刷新 profiles/provider_categories.last_seen_at。
 * 工作台挂载与每 5 分钟续期调用；matcher 对超过窗口（默认 30 分钟，环境变量可调）
 * 未续期的“僵尸在线”做离线过滤。仅本人行（withAuth 固定对象）。
 */
export const POST = withAuth(async (_req, user) => {
  const svc = getServiceClient();
  const nowIso = new Date().toISOString();
  const { error } = await svc.from("profiles").update({ last_seen_at: nowIso }).eq("id", user.id);
  if (error) return NextResponse.json({ error: "心跳保存失败", code: "HEARTBEAT_FAILED" }, { status: 500 });
  await svc
    .from("provider_categories")
    .update({ last_seen_at: nowIso })
    .eq("user_id", user.id)
    .then(() => {}, () => {});
  return NextResponse.json({ ok: true, lastSeenAt: nowIso });
});
