import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { isAdminProfile } from "@/lib/role";

/**
 * 模块5 管理员只读安全视图：最近 SOS 事件（坐标四舍三入脱敏）+ 守护轨迹摘要（每单最新点/点数）。
 * 仅管理员（会话 role/roles 双路识别）；不下发明文手机号等无关 PII。
 */
export const GET = withAuth(async (_req, user) => {
  const svc = getServiceClient();
  const { data: prof } = await svc.from("profiles").select("role, roles").eq("id", user.id).maybeSingle();
  if (!isAdminProfile(prof as { role?: string; roles?: unknown } | null)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const { data: evRows } = await svc
    .from("evidence_log")
    .select("id, protocol_id, order_id, payload, captured_by, created_at")
    .eq("event_type", "sos")
    .order("created_at", { ascending: false })
    .limit(20);
  const events = ((evRows ?? []) as Array<Record<string, unknown>>).map((r) => {
    const payload = (r.payload ?? {}) as Record<string, unknown>;
    const round3 = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v * 1000) / 1000 : null);
    return {
      id: String(r.id ?? ""),
      protocolId: r.protocol_id ?? r.order_id ?? null,
      triggeredBy: typeof payload.triggered_by === "string" ? payload.triggered_by : null,
      capturedBy: r.captured_by ?? null,
      lat: round3(payload.latitude),
      lng: round3(payload.longitude),
      createdAt: r.created_at ?? null,
    };
  });

  const { data: crumbs } = await svc
    .from("guard_breadcrumbs")
    .select("demand_id, lat, lng, created_at")
    .order("created_at", { ascending: false })
    .limit(200);
  const byDemand = new Map<string, { demandId: string; points: number; lastAt: string | null; lastLat: number | null; lastLng: number | null }>();
  for (const row of (crumbs ?? []) as Array<{ demand_id: string; lat: number | null; lng: number | null; created_at: string }>) {
    const cur = byDemand.get(row.demand_id);
    if (!cur) {
      byDemand.set(row.demand_id, {
        demandId: row.demand_id,
        points: 1,
        lastAt: row.created_at ?? null,
        lastLat: typeof row.lat === "number" ? Math.round(row.lat * 1000) / 1000 : null,
        lastLng: typeof row.lng === "number" ? Math.round(row.lng * 1000) / 1000 : null,
      });
    } else {
      cur.points += 1;
    }
  }

  return NextResponse.json({ events, trails: [...byDemand.values()].slice(0, 20) });
});
