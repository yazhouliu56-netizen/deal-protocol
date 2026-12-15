import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { backfillSupplyLocation } from "@/lib/provider/supply-sync";

/**
 * 模块2 服务方接单坐标写入：profiles.latitude/longitude（大厅距离计算源）
 * + provider_categories.current_location（激活 match_providers_nearby RPC 池）。
 * 仅本人（withAuth 用户固定为写入对象，身体参数里不接受他人 id）。
 */
export const POST = withAuth(async (req, user) => {
  const body = (await req.json().catch(() => ({}))) as { latitude?: unknown; longitude?: unknown };
  const lat = body.latitude;
  const lng = body.longitude;
  if (
    typeof lat !== "number" || typeof lng !== "number" ||
    !Number.isFinite(lat) || !Number.isFinite(lng) ||
    lat < -90 || lat > 90 || lng < -180 || lng > 180
  ) {
    return NextResponse.json({ error: "坐标不合法" }, { status: 400 });
  }
  const svc = getServiceClient();
  const { error } = await svc
    .from("profiles")
    // 批13：上报位置即活跃证明，同步刷新心跳时刻
    .update({ latitude: lat, longitude: lng, last_seen_at: new Date().toISOString() })
    .eq("id", user.id);
  if (error) return NextResponse.json({ error: "位置保存失败", code: "LOCATION_SAVE_FAILED" }, { status: 500 });

  // 批11：供给池 UPSERT 化——已有行回填坐标，无行借技能同步助手按类目建行（不再静默跳过）
  await backfillSupplyLocation(user.id, lat, lng);

  return NextResponse.json({ ok: true, latitude: lat, longitude: lng });
});
