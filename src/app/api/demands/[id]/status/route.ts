import { NextResponse } from "next/server"
import { withAuth } from "@/lib/api-auth"
import { getRouteClient } from "@/lib/supabase-route-client"
import { getServiceClient } from "@/lib/supabase-client"
import { DEMAND_STATUSES } from "@/lib/demand/state"
import { distanceKm } from "@/base/geo/geo"

/**
 * 模块5 履约推进：
 * - 线下单：ASSIGNED→DEPARTED→ARRIVED（附定位比对 + 生成 4 位到场核销码）→STARTED（须需求方确认到达
 *   或核销码通过或近距定位核验）→COMPLETED（≥2 凭证）；
 * - 纯线上单（bizParams.onlineOnly）：ASSIGNED→STARTED 直接办理，禁走出发/到达。
 * 全部 CAS 流转 + 合同须已全款托管 HELD。
 */
const GEO_VERIFY_MAX_M = 500;

export const PATCH = withAuth(async (req, user, ...args) => {
  const demandId = (await (args[0] as { params: Promise<{ id: string }> }).params).id
  const body = await req.json().catch(() => ({}))
  const { nextStatus, imageUrls } = body as { nextStatus?: string; imageUrls?: string[] }
  const providerId = user.id

  if (!nextStatus) {
    return NextResponse.json({ error: "参数不完整" }, { status: 400 })
  }

  const supabase = await getRouteClient()
  const svc = getServiceClient()

  // 需求行（含坐标/核销码/确认戳）与线上标记（协议行 bizParams）
  const { data: demandRow } = await supabase
    .from("demands")
    .select("id, status, matched_provider_id, latitude, longitude, arrival_code, arrival_confirmed_at, arrival_distance_m, protocol_id")
    .eq("id", demandId)
    .maybeSingle()
  const demand = demandRow as {
    status?: string; matched_provider_id?: string | null;
    latitude?: number | null; longitude?: number | null;
    arrival_code?: string | null; arrival_confirmed_at?: string | null;
    arrival_distance_m?: number | null; protocol_id?: string | null;
  } | null
  if (!demand) {
    return NextResponse.json({ error: "订单不存在" }, { status: 404 })
  }
  if (demand.matched_provider_id !== providerId) {
    return NextResponse.json({ error: "仅接单服务方可推进履约" }, { status: 403 })
  }

  let onlineOnly = false
  let demandLat = typeof demand.latitude === "number" ? demand.latitude : null
  let demandLng = typeof demand.longitude === "number" ? demand.longitude : null
  if (demand.protocol_id) {
    const { data: protoRow } = await svc
      .from("protocols")
      .select("category_fields")
      .eq("id", demand.protocol_id)
      .maybeSingle()
    const cf = ((protoRow as { category_fields?: Record<string, unknown> } | null)?.category_fields ?? {}) as Record<string, unknown>
    const bp = ((cf.bizParams ?? {}) as Record<string, unknown>) ?? {}
    onlineOnly = bp.onlineOnly === true
    if (demandLat == null && typeof cf.latitude === "number") demandLat = cf.latitude
    if (demandLng == null && typeof cf.longitude === "number") demandLng = cf.longitude
  }

  const TRANSITIONS: Record<string, string[]> = onlineOnly
    ? {
        [DEMAND_STATUSES.STARTED]: [DEMAND_STATUSES.ASSIGNED],
        [DEMAND_STATUSES.COMPLETED]: [DEMAND_STATUSES.STARTED],
      }
    : {
        [DEMAND_STATUSES.DEPARTED]: [DEMAND_STATUSES.ASSIGNED],
        [DEMAND_STATUSES.ARRIVED]: [DEMAND_STATUSES.DEPARTED],
        [DEMAND_STATUSES.STARTED]: [DEMAND_STATUSES.ARRIVED],
        [DEMAND_STATUSES.COMPLETED]: [DEMAND_STATUSES.STARTED],
      }
  const expectedList = TRANSITIONS[nextStatus]
  if (!expectedList) {
    return NextResponse.json(
      {
        error: onlineOnly ? "纯线上单无需出发/到场步骤，请直接办理" : "非法的目标流转状态",
        code: onlineOnly ? "ONLINE_NO_TRAVEL_STEPS" : "INVALID_TRANSITION",
      },
      { status: 400 },
    )
  }
  if (!expectedList.includes(demand.status ?? "")) {
    return NextResponse.json({ error: "状态流转冲突：订单可能已被取消或状态已发生变更" }, { status: 409 })
  }

  if (nextStatus === DEMAND_STATUSES.COMPLETED && (!imageUrls || imageUrls.length < 2)) {
    return NextResponse.json({ error: "未能通过合规校验：必须提供至少2张完工凭证" }, { status: 400 })
  }

  // 3B Task4：履约推进前置托管校验——关联合同必须已全款托管 HELD（无合同/未托管一律冻结推进）
  const { data: contractRow } = await supabase
    .from("contracts")
    .select("fund_status")
    .eq("demand_id", demandId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle()
  const fundStatus = (contractRow as { fund_status?: string } | null)?.fund_status
  if (fundStatus !== "HELD") {
    return NextResponse.json(
      {
        error: "CONTRACT_NOT_ESCROWED",
        message: fundStatus
          ? "合同尚未全款托管（或已终局），不可推进履约"
          : "未找到已生成合同，请先由服务方接单生成智能协议",
      },
      { status: 409 },
    )
  }

  // 模块5 到场核验：ARRIVED 记录定位与距离并生成核销码；STARTED 三选一门禁
  const arrivalExtra: Record<string, unknown> = {}
  let arrivalDistanceM: number | null = demand.arrival_distance_m ?? null
  let geoVerified = arrivalDistanceM != null && arrivalDistanceM <= GEO_VERIFY_MAX_M
  if (nextStatus === DEMAND_STATUSES.ARRIVED) {
    const lat = typeof body.latitude === "number" && Number.isFinite(body.latitude) ? body.latitude : null
    const lng = typeof body.longitude === "number" && Number.isFinite(body.longitude) ? body.longitude : null
    if (lat != null && lng != null) {
      arrivalExtra.arrival_latitude = lat
      arrivalExtra.arrival_longitude = lng
      if (demandLat != null && demandLng != null) {
        arrivalDistanceM = Math.round(distanceKm({ lat, lng }, { lat: demandLat, lng: demandLng }) * 1000)
        arrivalExtra.arrival_distance_m = arrivalDistanceM
        geoVerified = arrivalDistanceM <= GEO_VERIFY_MAX_M
      }
    }
    if (!demand.arrival_code) {
      arrivalExtra.arrival_code = String(1000 + Math.floor(Math.random() * 9000))
    }
  }
  if (nextStatus === DEMAND_STATUSES.STARTED && !onlineOnly) {
    const codeOk =
      typeof body.arrivalCode === "string" &&
      demand.arrival_code != null &&
      body.arrivalCode.trim() === String(demand.arrival_code)
    const confirmed = !!demand.arrival_confirmed_at
    if (!confirmed && !codeOk && !geoVerified) {
      return NextResponse.json(
        {
          error: "ARRIVAL_NOT_VERIFIED",
          message: "开工前需完成到场核验：请需求方在合同页点「确认到达」，或向需求方索取 4 位到场核销码后输入，或在订单地点附近完成定位后重试。",
        },
        { status: 409 },
      )
    }
  }

  const updatePayload: Record<string, unknown> = { status: nextStatus, ...arrivalExtra }
  if (nextStatus === DEMAND_STATUSES.COMPLETED) {
    updatePayload.certificate_images = imageUrls
  }

  const { data: updated, error } = await supabase
    .from("demands")
    .update(updatePayload)
    .eq("id", demandId)
    .eq("status", demand.status)
    .eq("matched_provider_id", providerId)
    .select()

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 })
  }

  if (!updated || updated.length === 0) {
    return NextResponse.json(
      { error: "状态流转冲突：订单可能已被取消或状态已发生变更" },
      { status: 409 },
    )
  }

  // 9 批过程轴同步：demands.status 推进同时写 contracts.service_stage（0-5 映射），失败仅告警。
  try {
    const { demandStatusToServiceStage } = await import("@/base/money/refund-unified")
    await supabase
      .from("contracts")
      // 批13：阶段推进同步刷新 stage_entered_at（SLA 计时起点）
      .update({ service_stage: demandStatusToServiceStage(nextStatus), stage_entered_at: new Date().toISOString() })
      .eq("demand_id", demandId)
  } catch (syncErr) {
    console.warn("[demands/status] service_stage sync failed (non-blocking):", syncErr)
  }

  // 13B 系统事件气泡：履约阶段推进同步进沟通室时间轴（失败不阻塞主推进）。
  try {
    const stageEventText: Record<string, string> = {
      DEPARTED: "服务方已出发，正在前往服务地点。",
      ARRIVED:
        arrivalDistanceM != null
          ? `服务方已到达服务地点（定位距离约 ${arrivalDistanceM} 米${geoVerified ? "，已核验" : "，偏差较大请需求方确认"}）。`
          : "服务方已到达服务地点（定位未核验，请需求方确认到达）。",
      STARTED: onlineOnly ? "服务方已开始办理（纯线上交付）。" : "服务已开始。",
      COMPLETED: "服务已完成，等待验收。",
    }
    const text = stageEventText[nextStatus]
    if (text) {
      const { data: cRow } = await supabase.from("contracts").select("id").eq("demand_id", demandId).maybeSingle()
      const cid = (cRow as { id?: string } | null)?.id
      if (cid) {
        const { writeSystemEvent } = await import("@/lib/chat/system-event")
        await writeSystemEvent(cid, text)
      }
    }
  } catch (eventErr) {
    console.warn("[demands/status] system event skipped:", eventErr)
  }

  return NextResponse.json({
    success: true,
    updatedStatus: nextStatus,
    arrivalDistanceM,
    geoVerified,
    onlineOnly,
  })
})
