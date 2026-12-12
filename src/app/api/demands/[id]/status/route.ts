import { NextResponse } from "next/server"
import { withAuth } from "@/lib/api-auth"
import { getRouteClient } from "@/lib/supabase-route-client"
import { DEMAND_STATUSES } from "@/lib/demand/state"

const STATE_TRANSITIONS: Record<string, string> = {
  [DEMAND_STATUSES.DEPARTED]: DEMAND_STATUSES.ASSIGNED,
  [DEMAND_STATUSES.ARRIVED]: DEMAND_STATUSES.DEPARTED,
  [DEMAND_STATUSES.STARTED]: DEMAND_STATUSES.ARRIVED,
  [DEMAND_STATUSES.COMPLETED]: DEMAND_STATUSES.STARTED,
}

export const PATCH = withAuth(async (req, user, ...args) => {
  const demandId = (await (args[0] as { params: Promise<{ id: string }> }).params).id
  const body = await req.json()
  const { nextStatus, imageUrls } = body
  const providerId = user.id

  if (!nextStatus) {
    return NextResponse.json({ error: "参数不完整" }, { status: 400 })
  }

  const expectedCurrentStatus = STATE_TRANSITIONS[nextStatus]
  if (!expectedCurrentStatus) {
    return NextResponse.json({ error: "非法的目标流转状态" }, { status: 400 })
  }

  if (nextStatus === DEMAND_STATUSES.COMPLETED && (!imageUrls || imageUrls.length < 2)) {
    return NextResponse.json({ error: "未能通过合规校验：必须提供至少2张完工凭证" }, { status: 400 })
  }

  const supabase = await getRouteClient()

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

  const updatePayload: Record<string, unknown> = { status: nextStatus }
  if (nextStatus === DEMAND_STATUSES.COMPLETED) {
    updatePayload.certificate_images = imageUrls
  }

  const { data: updated, error } = await supabase
    .from("demands")
    .update(updatePayload)
    .eq("id", demandId)
    .eq("status", expectedCurrentStatus)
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

  // 9 批过程轴同步：demands.status 推进同时写 contracts.service_stage（0-5 映射），
  // 消除双轨漂移；同步失败仅告警（列缺席老库不阻断主推进）。
  try {
    const { demandStatusToServiceStage } = await import("@/base/money/refund-unified")
    await supabase
      .from("contracts")
      .update({ service_stage: demandStatusToServiceStage(nextStatus) })
      .eq("demand_id", demandId)
  } catch (syncErr) {
    console.warn("[demands/status] service_stage sync failed (non-blocking):", syncErr)
  }

  // 13B 系统事件气泡：履约阶段推进同步进沟通室时间轴（失败不阻塞主推进）。
  try {
    const stageEventText: Record<string, string> = {
      DEPARTED: "服务方已出发，正在前往服务地点。",
      ARRIVED: "服务方已到达服务地点。",
      STARTED: "服务已开始。",
      COMPLETED: "服务已完成，等待验收。",
    };
    const text = stageEventText[nextStatus];
    if (text) {
      const { data: cRow } = await supabase.from("contracts").select("id").eq("demand_id", demandId).maybeSingle();
      const cid = (cRow as { id?: string } | null)?.id;
      if (cid) {
        const { writeSystemEvent } = await import("@/lib/chat/system-event");
        await writeSystemEvent(cid, text);
      }
    }
  } catch (eventErr) {
    console.warn("[demands/status] system event skipped:", eventErr)
  }

  return NextResponse.json({ success: true, updatedStatus: nextStatus })
})
