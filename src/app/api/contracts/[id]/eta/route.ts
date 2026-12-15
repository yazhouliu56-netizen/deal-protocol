import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { checkRateLimitDb } from "@/lib/rate-limit";
import { buildEtaSteps, distanceBand, etaClockLabel, etaMinutesFor, haversineKm, parsePointWkt } from "@/lib/contract/eta";

/**
 * 批18 买家轻 ETA（仅合同当事双方）：服务端计算档位与预计分钟，响应永不含任何经纬度数值；
 * 纯线上单 onlineOnly=true，前端据此省略在途步（本接口照常回步骤但无距离）。
 */
export const GET = withAuth(async (_req, user, ...args) => {
  const contractId = (await (args[0] as { params: Promise<{ id: string }> }).params).id;
  const rl = await checkRateLimitDb(`eta-read:${user.id}`, { windowMs: 60_000, maxRequests: 30 });
  if (!rl.allowed) return NextResponse.json({ error: "查询过于频繁，请稍后再试" }, { status: 429 });

  const svc = getServiceClient();
  const { data: ctr } = await svc
    .from("contracts")
    .select("id, customer_id, provider_id, demand_id, fund_status")
    .eq("id", contractId)
    .maybeSingle();
  const c = ctr as {
    customer_id?: string; provider_id?: string; demand_id?: string | null; fund_status?: string | null;
  } | null;
  if (!c) return NextResponse.json({ error: "合同不存在" }, { status: 404 });
  if (c.customer_id !== user.id && c.provider_id !== user.id) {
    return NextResponse.json({ error: "仅合同当事双方可查看进度" }, { status: 403 });
  }

  let demandStatus: string | null = null;
  let onlineOnly = false;
  let distanceKm: number | null = null;
  let hasSubmittedProof = false;

  if (c.demand_id) {
    const { data: dem } = await svc
      .from("demands")
      .select("status, latitude, longitude, protocol_id")
      .eq("id", c.demand_id)
      .maybeSingle();
    const d = dem as {
      status?: string | null; latitude?: number | null; longitude?: number | null; protocol_id?: string | null;
    } | null;
    demandStatus = d?.status ?? null;
    if (d?.protocol_id) {
      const { data: proto } = await svc
        .from("protocols")
        .select("category_fields")
        .eq("id", d.protocol_id)
        .maybeSingle();
      const bp = ((proto as { category_fields?: { bizParams?: Record<string, unknown> } } | null)?.category_fields?.bizParams ?? {}) as Record<string, unknown>;
      onlineOnly = bp.onlineOnly === true;
    }
    // 距离档位（仅线下且已出发有意义）：服务方最近心跳点位 ↔ 订单坐标；数值只在本服务端停留
    const demLat = Number(d?.latitude);
    const demLng = Number(d?.longitude);
    if (!onlineOnly && Number.isFinite(demLat) && Number.isFinite(demLng) && c.provider_id) {
      try {
        const { data: pcRows } = await svc
          .from("provider_categories")
          .select("current_location")
          .eq("user_id", c.provider_id)
          .not("current_location", "is", null)
          .limit(1);
        const pt = parsePointWkt(((pcRows ?? [])[0] as { current_location?: unknown } | undefined)?.current_location);
        if (pt) distanceKm = haversineKm({ lat: demLat, lng: demLng }, pt);
      } catch {
        distanceKm = null;
      }
    }
  }

  try {
    const { data: ms } = await svc
      .from("milestone_schedules")
      .select("id")
      .eq("contract_id", contractId)
      .not("submitted_at", "is", null)
      .limit(1);
    hasSubmittedProof = (ms ?? []).length > 0;
  } catch {
    hasSubmittedProof = false;
  }

  const steps = buildEtaSteps({ demandStatus, hasSubmittedProof, distanceKm });
  const band = distanceKm != null ? distanceBand(distanceKm) : null;
  const etaMinutes = distanceKm != null ? etaMinutesFor(distanceKm) : null;

  return NextResponse.json({
    onlineOnly,
    demandStatus,
    steps,
    distanceBandLabel: band?.label ?? null,
    etaMinutes,
    etaClock: etaMinutes != null ? etaClockLabel(Date.now(), etaMinutes) : null,
  });
});
