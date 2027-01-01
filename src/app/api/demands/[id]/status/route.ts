import { NextResponse } from "next/server"
import { withAuth } from "@/lib/api-auth"
import { getRouteClient } from "@/lib/supabase-route-client"
import { getServiceClient } from "@/lib/supabase-client"
import { DEMAND_STATUSES } from "@/lib/demand/state"
import { checkGeofenceArrival, GEOFENCE_DEFAULT_METERS } from "@/base/geo/geofence-watcher"
import {
  evaluateEldercareArrivalGate,
  isEldercareCompanionOrder,
  sanitizeArrivalPhotoUrl,
  ELDERCARE_HEALTH_REQUIRED_MESSAGE,
} from "@/base/contracts/eldercare-arrival"
import { recordEldercareArrivalHealth } from "@/lib/eldercare/arrival-health"

/**
 * 模块5 履约推进：
 * - 线下单：ASSIGNED→DEPARTED→ARRIVED（附定位比对 + 生成 4 位到场核销码）→STARTED（须需求方确认到达
 *   或核销码通过或近距定位核验）→COMPLETED（≥2 凭证）；
 * - 纯线上单（bizParams.onlineOnly）：ASSIGNED→STARTED 直接办理，禁走出发/到达。
 * 全部 CAS 流转 + 合同须已全款托管 HELD。
 */
// 第2B刀：到场核验改走高精围栏（geofence-watcher 50m 基准 + accuracy 漂移带），不再使用宽松 500m 口径。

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

  // 需求行（含坐标/核销码/确认戳）与线上标记（协议行 bizParams）：
  // 经纬度列已对 authenticated 列级回收，服务端核验读行走 service 客户端（坐标不回传客户端），权限在下方 matched 校验兜底。
  const { data: demandRow } = await svc
    .from("demands")
    .select("id, status, title, matched_provider_id, latitude, longitude, arrival_code, arrival_confirmed_at, arrival_distance_m, protocol_id, demander_id, customer_id, account_group_id")
    .eq("id", demandId)
    .maybeSingle()
  const demand = demandRow as {
    status?: string; matched_provider_id?: string | null;
    latitude?: number | null; longitude?: number | null;
    arrival_code?: string | null; arrival_confirmed_at?: string | null;
    arrival_distance_m?: number | null; protocol_id?: string | null; title?: string | null;
    demander_id?: string | null; customer_id?: string | null; account_group_id?: string | null;
  } | null
  if (!demand) {
    return NextResponse.json({ error: "订单不存在" }, { status: 404 })
  }
  if (demand.matched_provider_id !== providerId) {
    return NextResponse.json({ error: "仅接单服务方可推进履约" }, { status: 403 })
  }

  let onlineOnly = false
  let eldercareSignals: Array<string | null> = []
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
    eldercareSignals = [cf.category, cf.ammoId, cf.templateId, cf.scene, cf.categoryLabel, cf.title].map((v) => (typeof v === "string" ? v : null))
    if (demandLat == null && typeof cf.latitude === "number") demandLat = cf.latitude
    if (demandLng == null && typeof cf.longitude === "number") demandLng = cf.longitude
  }
  // 第5刀高龄陪伴/陪诊初态互认：分类只认标题与协议类目信号（非陪诊单恒 false 不触发门禁）
  const eldercare = !onlineOnly && isEldercareCompanionOrder({ title: demand.title, texts: eldercareSignals })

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
    .select("id, fund_status, terms, customer_id, account_group_id")
    .eq("demand_id", demandId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle()
  const fundStatus = (contractRow as { fund_status?: string } | null)?.fund_status
  const contractRowId = (contractRow as { id?: string } | null)?.id
  const contractCustomerId = (contractRow as { customer_id?: string | null } | null)?.customer_id ?? null
  const contractGroupId = (contractRow as { account_group_id?: string | null } | null)?.account_group_id ?? null
  const existingHealthAt = ((): string | null => {
    try {
      const t = JSON.parse(typeof (contractRow as { terms?: unknown } | null)?.terms === "string" ? String((contractRow as { terms?: unknown }).terms) : "{}") as { eldercareArrivalHealth?: { confirmedAt?: unknown } }
      return typeof t.eldercareArrivalHealth?.confirmedAt === "string" ? t.eldercareArrivalHealth.confirmedAt : null
    } catch { return null }
  })()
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

  // 第5刀初态互认门禁：陪诊单在 ARRIVED/STARTED 必须已勾选（或已有留痕），否则中文提示拦截（不误伤非陪诊单）
  const healthGate = evaluateEldercareArrivalGate({
    isEldercare: eldercare,
    nextStatus,
    confirmedByBody: body.eldercareHealthConfirmed === true,
    existingConfirmedAt: existingHealthAt,
  })
  if (!healthGate.allowed) {
    return NextResponse.json({ error: healthGate.code, message: ELDERCARE_HEALTH_REQUIRED_MESSAGE }, { status: 409 })
  }

  // 模块5 到场核验：ARRIVED 记录定位与距离并生成核销码；STARTED 三选一门禁
  const arrivalExtra: Record<string, unknown> = {}
  let arrivalDistanceM: number | null = demand.arrival_distance_m ?? null
  // 已落库值语义（第2B刀起）：arrival_distance_m 存「含精度漂移的有效距离」——围栏内为真实距离，
  // 围栏外为距离+漂移带（>50m），故 STARTED 复核以 ≤GEOFENCE_DEFAULT_METERS 判定与 ARRIVED 结论自洽；
  // 存量行（旧口径真实距离）以 ≤50 同样安全（旧 300m 行不再误判绿灯）。
  let geoVerified = arrivalDistanceM != null && arrivalDistanceM <= GEOFENCE_DEFAULT_METERS
  let geoWarning: string | undefined
  if (nextStatus === DEMAND_STATUSES.ARRIVED) {
    const lat = typeof body.latitude === "number" && Number.isFinite(body.latitude) ? body.latitude : null
    const lng = typeof body.longitude === "number" && Number.isFinite(body.longitude) ? body.longitude : null
    if (lat != null && lng != null) {
      arrivalExtra.arrival_latitude = lat
      arrivalExtra.arrival_longitude = lng
      const coordsValid = lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180
      if (demandLat != null && demandLng != null && coordsValid) {
        const accuracy =
          typeof body.accuracy === "number" && Number.isFinite(body.accuracy) && body.accuracy >= 0
            ? body.accuracy
            : undefined
        const geo = checkGeofenceArrival(
          accuracy != null ? { lat, lng, accuracy } : { lat, lng },
          { lat: demandLat, lng: demandLng },
        )
        arrivalDistanceM = Math.round(geo.isArrived ? geo.distanceMeters : geo.distanceMeters + (accuracy ?? 0))
        arrivalExtra.arrival_distance_m = arrivalDistanceM
        geoVerified = geo.isArrived
        if (!geo.isArrived) {
          geoWarning = geo.accuracyWarning
            ? "定位精度偏差较大，未在高精围栏（50 米）内，开工需买家确认或输入核销码"
            : "未在高精围栏（50 米）内，开工需买家确认或输入核销码"
        }
      } else {
        // 有坐标但无服务点坐标/坐标越界：不给定位绿灯（无坐标场景在下方保持存量判定兼容）
        geoVerified = false
        geoWarning = "定位坐标无效或订单缺少服务点坐标，未在高精围栏（50 米）内，开工需买家确认或输入核销码"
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
    // 列级 SELECT 回收后裸 select()（*）会 permission denied：只返回白名单列。
    .select("id, status")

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

  // 第5刀：初态互认留痕（terms 合并 + 现场照 evidence 锚；助手内 best-effort，失败不回滚推进）
  if (eldercare && body.eldercareHealthConfirmed === true && contractRowId) {
    await recordEldercareArrivalHealth(svc, {
      contractId: contractRowId,
      demandId,
      providerId,
      photoUrl: sanitizeArrivalPhotoUrl(body.eldercareArrivalPhotoUrl),
    })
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

  // 第2-1A刀：关键节点直推户主与代付子女（best-effort，不阻断主流程；去重排除操作者与买家本人）。
  try {
    const familyGroupId = demand.account_group_id ?? contractGroupId ?? null
    const buyerId = contractCustomerId ?? demand.customer_id ?? demand.demander_id ?? null
    const nodeCopy: Record<string, { title: string; content: string }> = {
      DEPARTED: { title: "师傅已经出发", content: "服务方已出发，正在前往服务地点。您可在合同页查看实时进度。" },
      ARRIVED: {
        title: "师傅已到达",
        content:
          "服务方已到达服务地点。" +
          (eldercare && (body.eldercareHealthConfirmed === true || !!existingHealthAt)
            ? "已当面确认长辈意识清醒、行动平稳，家属可以安心。"
            : ""),
      },
      STARTED: {
        title: "服务已开始",
        content: onlineOnly ? "服务方已开始办理，如需查看进度请打开合同页。" : "服务已经开始，如需查看进度请打开合同页。",
      },
      COMPLETED: { title: "服务已完成", content: "服务已完成，等待买家验收。进度可在合同页查看。" },
    }
    const copy = nodeCopy[nextStatus]
    if (copy && familyGroupId && buyerId) {
      const [{ data: memberRows }, { data: groupRow }] = await Promise.all([
        svc.from("group_members").select("user_id, member_role").eq("group_id", familyGroupId),
        svc.from("account_groups").select("owner_user_id").eq("id", familyGroupId).maybeSingle(),
      ])
      const members = (memberRows ?? []) as Array<{ user_id: string; member_role: string }>
      const ownerId = (groupRow as { owner_user_id?: string | null } | null)?.owner_user_id ?? null
      const targets = [...new Set([
        ...(ownerId ? [ownerId] : []),
        ...members.filter((m) => m.member_role === "payer_admin").map((m) => m.user_id),
      ])].filter((uid) => uid && uid !== providerId && uid !== buyerId)
      if (targets.length > 0) {
        const linkUrl = contractRowId ? `/workspace/contracts/${contractRowId}` : `/demands/${demandId}`
        await svc.from("notifications").insert(
          targets.map((uid) => ({
            user_id: uid,
            title: copy.title,
            content: copy.content,
            type: "contract_update",
            link_url: linkUrl,
            metadata: { contractId: contractRowId, demandId, category: "order" },
          })),
        )
      }
    }
  } catch (notifyErr) {
    console.warn("[demands/status] family notify skipped:", notifyErr)
  }

  return NextResponse.json({
    success: true,
    updatedStatus: nextStatus,
    arrivalDistanceM,
    geoVerified,
    ...(geoWarning ? { geoWarning } : {}),
    onlineOnly,
    eldercare,
  })
})
