import { NextResponse, after } from "next/server"
import { revalidatePath } from "next/cache"
import { withAuth } from "@/lib/api-auth"
import { getRouteClient } from "@/lib/supabase-route-client"
import { getServiceClient } from "@/lib/supabase-client"
import { checkRateLimit, rateLimitResponse, RULE_DEFAULT } from "@/lib/rate-limit"
import { checkTextsCompliance, collectStrings, COMPLIANCE_MESSAGE } from "@/base/safe/content-compliance"
import { loadComplianceContext } from "@/lib/compliance/context"
import type { SupabaseClient } from "@supabase/supabase-js"
import { triggerDemandWakeup } from "@/lib/notifications/dispatch-wakeup"

// P0-01: 统一代码路径 — demands 路由转写至 protocols/contracts 核心数据源
// 保持旧 API 接口不变，但主力读写走 protocols 表

function toProtocolCoreFields(body: Record<string, unknown>, info?: Record<string, unknown>): Record<string, unknown> {
  const title = info?.title ?? body.title
  const desc = info?.description ?? body.description
  const address = info?.address ?? body.address
  return {
    title: title ?? '',
    description: [desc, address && `${address}`].filter(Boolean).join('\n'),
  }
}

function toProtocolCategoryFields(body: Record<string, unknown>, info?: Record<string, unknown>): Record<string, unknown> {
  const fields: Record<string, unknown> = {}
  if (info?.budgetMin != null) fields.budget_min = info.budgetMin
  if (info?.budgetMax != null) fields.budget_max = info.budgetMax
  if (body.budgetMin != null) fields.budget_min = body.budgetMin
  if (body.budgetMax != null) fields.budget_max = body.budgetMax
  if (body.budget != null) fields.budget = body.budget
  if (info?.urgency) fields.urgency = info.urgency
  if (body.urgency) fields.urgency = body.urgency
  // P7 阶段计划（用户确认版，建单前已校验；存档供合同里程碑物化＋观察期审计）。
  if (body.stages != null) fields.stages = body.stages
  if (info && (info as Record<string, unknown>).stages != null) {
    fields.stages = (info as Record<string, unknown>).stages
  }
  // 增长归因透传（m20/f20 投流：零 DDL，category_fields 扩展位直存，ROI 口径）。
  if (body.attribution != null && typeof body.attribution === "object") fields.attribution = body.attribution
  if (info?.attribution != null && typeof info.attribution === "object") fields.attribution = info.attribution
  // 3A Task3 H8：动态字段全存库——弹药 id / 动态表单参数袋 / 结构化开始时间此前
  // 在 DB 发单路径被整体丢弃，现统一落 category_fields 扩展位（零 DDL）。
  if (typeof body.ammoId === "string" && body.ammoId) fields.ammoId = body.ammoId
  if (body.bizParams != null && typeof body.bizParams === "object") fields.bizParams = body.bizParams
  // 9 批幂等键落库（category_fields 扩展位，零 DDL）：同用户同键重提返回既有单。
  if (typeof body.clientRequestId === "string" && body.clientRequestId && body.clientRequestId.length <= 80) {
    fields.clientRequestId = body.clientRequestId
  }
  if (typeof body.startsAt === "string" && body.startsAt) fields.startsAt = body.startsAt
  else if (typeof body.startsAt === "number" && Number.isFinite(body.startsAt)) fields.startsAt = new Date(body.startsAt).toISOString()
  if (typeof body.latitude === "number") fields.latitude = body.latitude
  if (typeof body.longitude === "number") fields.longitude = body.longitude
  return fields
}

async function makeProtocolPayload(userId: string, body: Record<string, unknown>, info?: Record<string, unknown>) {
  const category = (info?.category ?? body.category) as string
  // 3A Task3：risk_tier/response_mode 不再写死——按 ammoId（显式）或类目自由文本
  // 解析模板：transferPolicy.riskTier R1/R2/R3 → low/medium/high；responseMode
  // 取 holographic 声明值（模板 JSON 可携带），缺省 grab_first。
  let riskTier = 'low'
  let responseMode = 'grab_first'
  try {
    const { getAmmoById, resolveAmmoByFreeText, listRegisteredAmmos } =
      await import("@/ammo/registry")
    const ammoId = typeof body.ammoId === "string" ? body.ammoId : undefined
    let ammo: ReturnType<typeof getAmmoById> | undefined
    if (ammoId && listRegisteredAmmos().some((a) => a.ammoId === ammoId)) {
      ammo = getAmmoById(ammoId)
    } else if (category) {
      const hit = resolveAmmoByFreeText(String(category))
      if (hit) ammo = getAmmoById(hit.ammoId)
    }
    const holo = ammo?.holographic as unknown as Record<string, unknown> | undefined
    const tp = ((ammo as unknown as Record<string, unknown>)?.transferPolicy ??
      holo?.transferPolicy) as { riskTier?: string } | undefined
    const rt = tp?.riskTier
    if (rt === "R2") riskTier = "medium"
    else if (rt === "R3") riskTier = "high"
    const rm = (ammo?.holographic as unknown as Record<string, unknown> | undefined)?.responseMode
    if (typeof rm === "string" && rm) responseMode = rm
  } catch {
    /* 注册表不可用时回落默认档（low/grab_first） */
  }

  const payload: Record<string, unknown> = {
    demander_id: userId,
    category,
    core_fields: toProtocolCoreFields(body, info),
    category_fields: toProtocolCategoryFields(body, info),
    status: 'pending_confirm',
    risk_tier: riskTier,
    response_mode: responseMode,
  }
  if (body.longitude != null && body.latitude != null) {
    payload.location = `POINT(${body.longitude} ${body.latitude})`
  }
  return payload
}

function resolveDemandPrice(
  body: Record<string, unknown>,
  info?: Record<string, unknown>,
): number | null {
  const cands = [body.budget, info?.budget, body.budgetMin, info?.budgetMin]
  for (const c of cands) {
    const n = Number(c)
    if (Number.isFinite(n) && n > 0) return n
  }
  return null
}

// Step3b 方案A：发单同路由原子双写 protocols + demands（protocol_id 硬桥接）。
// demands 写失败 → 物理删除刚建 protocol 补偿，绝对零孤儿协议。
async function createProtocolWithDemand(
  svc: SupabaseClient,
  userId: string,
  payload: Record<string, unknown>,
  body: Record<string, unknown>,
  info?: Record<string, unknown>,
  dues?: { publishFeeDue: number; customPlatformDue: number },
  booking?: { status: string; timeslotStart: string | null; timeslotEnd: string | null } | null,
) {
  const { data: protocol, error } = await svc.from('protocols').insert(payload).select().single()
  if (error || !protocol) throw error ?? new Error("Protocol insert failed")

  const withSlot = booking != null && booking.timeslotStart != null && booking.timeslotEnd != null
  // 批12：预授权直签 / 定向邀约 / 复约来源（顶层 body 或 bizParams 任一携带；列缺席老库走下方 fallback 剥离）
  const bizForFlags = ((body.bizParams ?? {}) as Record<string, unknown>) ?? {}
  const preAuthWanted = body.preAuthorized === true || bizForFlags.preAuthorized === true
  const targetProviderIdRaw =
    (typeof body.targetProviderId === "string" ? body.targetProviderId : null) ??
    (typeof bizForFlags.targetProviderId === "string" ? (bizForFlags.targetProviderId as string) : null)
  const rebookFromRaw =
    (typeof body.rebookFromContractId === "string" ? body.rebookFromContractId : null) ??
    (typeof bizForFlags.rebookFromContractId === "string" ? (bizForFlags.rebookFromContractId as string) : null)
  const { normalizeUuid } = await import("@/lib/demand/targeted")
  const targetProviderId = normalizeUuid(targetProviderIdRaw)
  const rebookFromContractId = normalizeUuid(rebookFromRaw)
  // 批20：直签标志 / 家庭归因 / 推广码归因（顶层 body 或 bizParams 任一携带）
  const b20IsDirect = body.isDirectContract === true || bizForFlags.isDirectContract === true
  const b20AccountGroupId = normalizeUuid(
    typeof body.accountGroupId === "string" ? body.accountGroupId : typeof bizForFlags.accountGroupId === "string" ? (bizForFlags.accountGroupId as string) : null,
  )
  const b20PromoCodeRaw =
    typeof body.promoCode === "string" ? body.promoCode
    : typeof bizForFlags.promoCode === "string" ? (bizForFlags.promoCode as string)
    : typeof body.demandPromoCode === "string" ? body.demandPromoCode
    : null
  let b20DemandOrgId: string | null = null
  if (b20PromoCodeRaw) {
    try {
      const { findOrgByPromoCode } = await import("@/lib/partner/service")
      const org = await findOrgByPromoCode(svc, b20PromoCodeRaw)
      if (org?.status === "active") b20DemandOrgId = org.id
    } catch { /* 推广码解析缺席按无归因不阻断发单 */ }
  }
  const demandRow: Record<string, unknown> = {
    protocol_id: protocol.id,
    demander_id: userId,
    client_id: userId,
    customer_id: userId,
    title: (info?.title ?? body.title ?? '未命名需求') as string,
    price: resolveDemandPrice(body, info),
    status: booking?.status ?? 'OPEN',
    // P5b：应收落行（实收在 escrow 支付时并入；列缺席的老库由迁移补）。
    publish_fee_due: dues?.publishFeeDue ?? 0,
    custom_platform_due: dues?.customPlatformDue ?? 0,
    // 模块2：需求坐标直存列（前端传了才写；老库未迁移时由下方 fallback 400 守卫剥离重试）
    ...(typeof body.latitude === "number" ? { latitude: body.latitude } : {}),
    ...(typeof body.longitude === "number" ? { longitude: body.longitude } : {}),
    // R-0928-12 预约时段（即时单不带键，老库字节等价；缺列老库走下方 fallback）。
    ...(withSlot ? { timeslot_start: booking.timeslotStart, timeslot_end: booking.timeslotEnd } : {}),
    // 批12 A1 极速预授权：暂不扣款，接单瞬间自动托管（mock 通道）；金额锚=发单价。
    ...(preAuthWanted
      ? {
          // 非生产环境预锁定本地测试通道（mock），与收银台「模拟托管」同口径；生产按配置通道为准
          pre_authorized_channel: process.env.NODE_ENV === "production" ? (process.env.PAYMENT_CHANNEL || "mock") : "mock",
          pre_authorized_at: new Date().toISOString(),
          pre_authorized_amount: resolveDemandPrice(body, info),
        }
      : {}),
    ...(targetProviderId ? { target_provider_id: targetProviderId } : {}),
    ...(rebookFromContractId ? { rebook_from_contract_id: rebookFromContractId } : {}),
    // 批20 归因列（家庭/直签/推广组织；老库缺列走下方 fallback 剥离）
    ...(b20AccountGroupId ? { account_group_id: b20AccountGroupId } : {}),
    ...(b20IsDirect ? { is_direct_contract: true } : {}),
    ...(b20DemandOrgId ? { demand_partner_org_id: b20DemandOrgId } : {}),
    // 批19C 多席位拓扑列（默认 1:1；bizParams 携带才写，老库缺列走下方 fallback 剥离）
    // 收敛口径：仅 one_to_many 与 buddy_meetup 已接线；many_to_one/many_to_many（AA 凑齐）未实现，
    // 枚举保留为未来扩展但发单入口不写列、不向用户提供，避免假履约承诺。
    ...(() => {
      const topo = String(bizForFlags.topologyMode ?? body.topologyMode ?? "one_to_one");
      const allowed = ["one_to_one", "one_to_many", "buddy_meetup"];
      const topoMode = allowed.includes(topo) ? topo : "one_to_one";
      if (topoMode === "one_to_one") return {};
      const clamp = (v: unknown, fb: number) => {
        const n = Number(v);
        return Number.isFinite(n) ? Math.min(20, Math.max(1, Math.floor(n))) : fb;
      };
      return {
        topology_mode: topoMode,
        demander_slots: 1,
        provider_slots: clamp(bizForFlags.providerSlots ?? body.providerSlots, topoMode === "one_to_many" ? 2 : 1),
        is_zero_commission_buddy: topoMode === "buddy_meetup",
      };
    })(),
  }
  const { error: demandError, data: demandInserted } = await svc.from('demands').insert(demandRow).select('id').single()
  if (demandError) {
    // 预约单 fail-closed：时段列缺席＝迁移未应用，降级成即时单是错单（会立刻被抢），直接报迁移。
    if (withSlot && /timeslot_start|timeslot_end/.test(demandError.message)) {
      await svc.from('protocols').delete().eq('id', protocol.id)
      throw new Error("预约建单需先应用 timeslot 迁移（20260928_demand_timeslots）")
    }
    // 列缺席兼容：老库无迁移时退化为无应收建单（费收在 P8 通道落地后统一对账）。
    const missingColumn = /publish_fee_due|custom_platform_due|fee_status|latitude|longitude|pre_authorized|target_provider_id|rebook_from_contract_id|topology_mode|demander_slots|provider_slots|is_zero_commission_buddy|account_group_id|is_direct_contract|demand_partner_org_id|supply_partner_org_id/.test(demandError.message)
    if (missingColumn) {
      if (withSlot) {
        await svc.from('protocols').delete().eq('id', protocol.id)
        throw new Error("预约建单需先应用 timeslot 迁移（20260928_demand_timeslots）")
      }
      const retry = await svc.from('demands').insert({
        protocol_id: protocol.id,
        demander_id: userId,
        client_id: userId,
        customer_id: userId,
        title: demandRow.title,
        price: demandRow.price,
        status: 'OPEN',
      }).select('id').single()
      if (retry.error) {
        await svc.from('protocols').delete().eq('id', protocol.id)
        throw new Error(`Demand bridge insert failed, protocol compensated: ${retry.error.message}`)
      }
      return { protocol, demandId: (retry.data as { id: string } | null)?.id ?? null }
    }
    await svc.from('protocols').delete().eq('id', protocol.id)
    throw new Error(`Demand bridge insert failed, protocol compensated: ${demandError.message}`)
  }
  // 批20：家庭单建单后通知代付管理员户主（长辈发单→子女代付；best-effort 不阻断建单结论）
  if (b20AccountGroupId) {
    try {
      const { notifyHouseholdOrderCreated } = await import("@/lib/household/service")
      await notifyHouseholdOrderCreated(svc, {
        accountGroupId: b20AccountGroupId,
        actorId: userId,
        demandId: (demandInserted as { id: string } | null)?.id ?? null,
        title: typeof demandRow.title === "string" ? demandRow.title : null,
      })
    } catch { /* 通知失败不阻断发单 */ }
  }
  // 第2A刀：家庭共享禁忌脱敏注入预览上下文（best-effort 回写分类字段，失败不阻断发单）
  if (b20AccountGroupId) {
    try {
      const { getMaskedHouseholdTaboos } = await import("@/lib/household/service")
      const tabs = await getMaskedHouseholdTaboos(svc, b20AccountGroupId)
      if (tabs.length > 0) {
        const { data: cur } = await svc.from('protocols').select('category_fields').eq('id', protocol.id).maybeSingle()
        const cf = { ...(((cur?.category_fields ?? {}) as Record<string, unknown>)) }; const bp = { ...(((cf.bizParams ?? {}) as Record<string, unknown>)) }; bp.householdTaboos = tabs
        const prev = (bp.protocolPreview && typeof bp.protocolPreview === "object" ? { ...(bp.protocolPreview as Record<string, unknown>) } : null); if (prev) {
          const resp = Array.isArray(prev.responsibilities) ? [...(prev.responsibilities as string[])] : []; const line = `家庭禁忌：${tabs.join("；")}`.slice(0, 80)
          if (!resp.some((r) => String(r).startsWith("家庭禁忌"))) resp.push(line)
          prev.responsibilities = resp; bp.protocolPreview = prev }
        cf.bizParams = bp; await svc.from('protocols').update({ category_fields: cf }).eq('id', protocol.id)
      }
    } catch { /* 禁忌注入失败不阻断发单 */ }
  }
  return { protocol, demandId: (demandInserted as { id: string } | null)?.id ?? null }
}

async function autoMatchProtocol(supabase: SupabaseClient, protocolId: string, category: string): Promise<void> {
  try {
    const { routeProtocol } = await import("@/modules/m06-matching-routing/matcher")
    const { data: protocol } = await supabase
      .from('protocols')
      .select('category_fields, location, demander_id, core_fields')
      .eq('id', protocolId)
      .single()
    if (!protocol) return
    const catFields = protocol.category_fields as Record<string, unknown> ?? {}
    // 坐标来源优先级：category_fields 数值经纬度（建单落库直存）> location GeoJSON/WKT。
    // geography 经 PostgREST 回读为 EWKB 十六进制串——切勿对其跑数字正则（会抠出垃圾坐标）。
    let lng = typeof catFields.longitude === "number" ? catFields.longitude : 0
    let lat = typeof catFields.latitude === "number" ? catFields.latitude : 0
    if (!lng && !lat) {
      const locRaw = protocol.location as unknown
      if (typeof locRaw === "string" && /POINT\s*\(/i.test(locRaw)) {
        const nums = locRaw.match(/-?\d+(\.\d+)?/g)?.map(Number) ?? []
        if (nums.length >= 2) [lng, lat] = nums
      } else if (locRaw && typeof locRaw === "object") {
        const coords = (locRaw as { coordinates?: number[] }).coordinates
        if (Array.isArray(coords) && coords.length >= 2) [lng, lat] = coords
      }
    }
    // 批12 定向邀约优先：保护期内只向目标服务方推送（不走公开匹配池），期满自动回落公开精推。
    try {
      const svc0 = getServiceClient()
      const { data: linked0 } = await svc0.from("demands").select("id, target_provider_id, created_at, demander_id").eq("protocol_id", protocolId).limit(1)
      const tRow = ((linked0 ?? []) as { id: string; target_provider_id?: string | null; created_at?: string | null; demander_id?: string | null }[])[0]
      const bizTarget = ((catFields.bizParams ?? {}) as Record<string, unknown>).targetProviderId
      const targetId = tRow?.target_provider_id ?? (typeof bizTarget === "string" ? bizTarget : null)
      if (targetId && targetId !== tRow?.demander_id) {
        const { isTargetProtected } = await import("@/lib/demand/targeted")
        if (isTargetProtected(tRow?.created_at ?? null, Date.now())) {
          const title0 =
            ((protocol as { core_fields?: Record<string, unknown> }).core_fields?.title as string | undefined) ?? "新需求"
          await svc0.from("notifications").insert({
            user_id: targetId,
            title: `定向邀约：${title0}`,
            content: `下单人定向邀约您处理「${title0}」，保护期内优先等您接单，去需求大厅查看。`,
            type: "demand_match",
            link_url: "/?view=provider",
            metadata: { category: "order", protocolId, demandId: tRow?.id ?? null, targeted: true, matchReason: "定向邀约" },
          }).then(() => {}, () => {})
          triggerDemandWakeup(svc0, { demandId: tRow?.id ?? null, protocolId, title: title0, wave: 1, candidates: [{ providerId: targetId }] })
          return
        }
      }
    } catch {
      /* 定向推送失败回落公开匹配主链 */
    }

    const matched = await routeProtocol({ protocolId, latitude: lat, longitude: lng, category })

    // 批11 分波次公平精推：interest_list 只进大厅列表不群发；B 比选单推 Top8 邀报价；
    // A1/A2 先精推 Top3（优先窗口 60 秒）再扩波次批（第 5 批持久化于 demand_dispatch_waves，CAS 防重）。
    const demanderId = (protocol as { demander_id?: string | null }).demander_id ?? null
    const title =
      ((protocol as { core_fields?: Record<string, unknown> }).core_fields?.title as string | undefined) ??
      "新需求"
    const svc = getServiceClient()
    const { data: linkedDemand } = await svc.from("demands").select("id, status").eq("protocol_id", protocolId).limit(1)
    const demandId = ((linkedDemand ?? []) as { id: string; status?: string }[])[0]?.id ?? null
    const bizQuoteMode = ((catFields.bizParams ?? {}) as Record<string, unknown>).quoteMode
    const isMultiQuote = bizQuoteMode === "B"

    if (matched?.responseMode === "interest_list") {
      try {
        await svc.from("metric_events").insert({
          name: "demand.match_interest_list_only",
          value: 1,
          tags: { protocolId },
        })
      } catch { /* 指标失败不阻断 */ }
    } else {
      const infos = (matched?.candidates ?? [])
        .filter((c) => c.providerId !== demanderId)
      if (infos.length > 0) {
        // 第 5 批：波次分发抽离至 lib/dispatch/wave-dispatch（持久化 + CAS 防重 + 到期/提前推进）
        const { dispatchMatchedWaves } = await import("@/lib/dispatch/wave-dispatch")
        await dispatchMatchedWaves(svc, { demandId, protocolId, title, isMultiQuote, infos })
      }
    }

  } catch (err) {
    // H11：匹配异常显式记录（原 console.warn 静默跳过已改为 error + 指标）
    console.error("[demands] auto-match failed:", err)
    try {
      const svc = getServiceClient()
      await svc.from("metric_events").insert({
        name: "demand.automatch_failed",
        value: 1,
        tags: { protocolId, error: String(err).slice(0, 80) },
      })
    } catch { /* 指标失败不阻断发单主流程 */ }
  }
}

/**
 * P7 阶段计划校验（建单前）：用户确认版 plan 存档（source 标记供观察期审计）。
 * 缺席 → 单阶段默认（不阻断）；非法 → 400。
 */
async function validateStages(body: Record<string, unknown>): Promise<string | null> {
  const stages = body.stages as { title: string; weightPct: number; acceptance: string }[] | undefined;
  if (stages == null) {
    body.stages = [{ title: "整单一次交付", weightPct: 100, acceptance: "按订单要求整体验收", source: "default" }];
    return null;
  }
  const { validateStagePlan } = await import("@/base/stages/plan");
  const errors = validateStagePlan(stages);
  if (errors.length > 0) return `阶段计划非法: ${errors.join("；")}`;
  body.stages = (stages as Record<string, unknown>[]).map((s) => ({ ...s, source: body.stageSource ?? "user" }));
  return null;
}

/**
 * P5a 定制行项＋发布费应收（用户裁决 2026-09-18）。
 * customItems: [{ dim_key, amount }]（amount ≥ 底价，否则 400）。
 * 发布费：3 单/天/人免费，超出 1 元/单——此处只计应收（custom.publishFeeDue），
 * 实收在 P5b 支付时并入；定制平台费 1 元/项同样计应收待 P5b。
 * 两段式：validateCustom（建单前，防孤儿单）→ insertCustomRows（建单后）。
 */
interface ValidatedCustom {
  rows: { demand_id?: string; dim_key: string; amount: number; floor: number; status: string }[]
  customTotal: number
  publishFeeDue: number
  customPlatformDue: number
  validationError?: string
}

async function validateCustom(
  svc: SupabaseClient,
  userId: string,
  body: Record<string, unknown>,
  baseAmount: number,
): Promise<ValidatedCustom> {
  const items = (body.customItems ?? []) as { dim_key: string; amount: number }[]

  // 发布费计数（自然天，demands.created_at；本单尚未落库，计数天然是"之前"）。
  let publishFeeDue = 0
  try {
    const { getConfig } = await import("@/lib/platform/config")
    const cfg = await getConfig()
    const dayStart = new Date()
    dayStart.setHours(0, 0, 0, 0)
    const { count } = await svc
      .from("demands")
      .select("id", { count: "exact", head: true })
      .eq("demander_id", userId)
      .gte("created_at", dayStart.toISOString())
    if ((count ?? 0) + 1 > (cfg.fees.publishFee?.freePerDay ?? 3)) {
      publishFeeDue = cfg.fees.publishFee?.unitPrice ?? 1
    }
  } catch (countErr) {
    // H11：计数失败不再静默——显式 error 留痕后仍 fail-open（应收记 0 不阻断发单）。
    console.error("[demands] publish fee count failed (fail-open, due=0):", countErr)
  }

  if (!Array.isArray(items) || items.length === 0) {
    return { rows: [], customTotal: 0, publishFeeDue, customPlatformDue: 0 }
  }
  const { data: floors } = await svc.from("custom_dim_floors").select("*").eq("active", true)
  const { validateCustomItems, floorForDim } = await import("@/base/custom/pricing")
  const dimMap = new Map(
    ((floors ?? []) as { dim_key: string; mode: "fixed" | "percent"; fixed_amount: number; percent_rate: number }[])
      .map((d) => [d.dim_key, { dim_key: d.dim_key, mode: d.mode, fixed_amount: Number(d.fixed_amount), percent_rate: Number(d.percent_rate) }]),
  )
  const normalized = items.map((it) => ({ dim_key: String(it.dim_key), amount: Number(it.amount) }))
  const errors = validateCustomItems(normalized, dimMap, baseAmount)
  if (errors.length > 0) {
    return { rows: [], customTotal: 0, publishFeeDue, customPlatformDue: 0, validationError: errors.join("；") }
  }
  const rows = normalized.map((it) => ({
    dim_key: it.dim_key,
    amount: it.amount,
    floor: floorForDim(dimMap.get(it.dim_key)!, baseAmount),
    status: "active",
  }))
  const customTotal = rows.reduce((s, r) => s + r.amount, 0)
  return { rows, customTotal, publishFeeDue, customPlatformDue: rows.length * 1 }
}

async function insertCustomRows(
  svc: SupabaseClient,
  demandId: string,
  rows: { dim_key: string; amount: number; floor: number; status: string }[],
): Promise<void> {
  if (rows.length === 0) return
  const { error } = await svc
    .from("demand_customizations")
    .insert(rows.map((r) => ({ ...r, demand_id: demandId })))
  if (error) throw new Error(`定制行项落库失败: ${error.message}`)
}

export const POST = withAuth(async (req, user) => {  const userResult = checkRateLimit(`demands:create:user:${user.id}`, RULE_DEFAULT)
  if (!userResult.allowed) return rateLimitResponse(userResult.resetAt)

  const supabase = await getRouteClient()
  // 写操作走 service_role：protocols 表 RLS 暂无 INSERT 策略（见
  // supabase/migrations/20260905_protocols_insert_policy.sql），用户 token
  // 直插必 42501。withAuth 已验明正身，demander_id 强制取 user.id，防越权。
  const svc = getServiceClient()

  // P2-b 实名门禁（发单侧）：FULL（手机＋身份证＋人脸＋系统 approved）或存量宽限。
  // 缺列降级：迁移未应用时回落旧 approved 口径（部署偏斜期不断流；列齐后走 FULL）。
  {
    const { checkVerificationGate } = await import("@/base/safe/verification")
    const FULL_COLS = "verification_status, phone_verified_at, verification_id_number, face_verified_at, created_at"
    let vp: Record<string, unknown> | null = null
    const full = await svc.from("profiles").select(FULL_COLS).eq("id", user.id).single()
    if (full.error && (full.error.code === "42703")) {
      const base = await svc.from("profiles").select("verification_status").eq("id", user.id).single()
      if (base.error || !base.data) {
        return NextResponse.json({ error: "查询用户信息失败" }, { status: 500 })
      }
      if ((base.data as { verification_status?: string }).verification_status !== "approved") {
        return NextResponse.json({ reason: "发单失败：请先完成实名身份验证！", code: "VERIFICATION_REQUIRED" }, { status: 403 })
      }
    } else {
      if (full.error || !full.data) {
        return NextResponse.json({ error: "查询用户信息失败" }, { status: 500 })
      }
      vp = full.data as Record<string, unknown>
      const gate = checkVerificationGate(
        vp as Parameters<typeof checkVerificationGate>[0],
        Date.now(),
      )
      if (!gate.allowed) {
        return NextResponse.json(
          { reason: `发单失败：请先完成实名认证（缺：${gate.missing.join("、")}）`, missing: gate.missing, code: "VERIFICATION_REQUIRED" },
          { status: 403 },
        )
      }
    }
  }

  try {
    const body = await req.json()

    // 12 批三级合规（落库前全量扫描）：违法红线 400 拒绝落库；场景偏好放行（卡上已温和提醒，审计留痕）。
    {
      const comp = checkTextsCompliance(collectStrings(body), {
        ...(await loadComplianceContext()),
        category: typeof body.category === "string" ? body.category : null,
      })
      if (comp.tier !== "ok") {
        const { logComplianceHit } = await import("@/lib/compliance/audit-log")
        await logComplianceHit({
          userId: user.id,
          source: "demands.create",
          tier: comp.tier,
          reasons: comp.reasons,
          text: collectStrings(body).join(" "),
          categoryKey: typeof body.category === "string" ? body.category : null,
        })
      }
      if (comp.tier === "hard") {
        return NextResponse.json(
          { error: COMPLIANCE_MESSAGE, code: "COMPLIANCE_BLOCKED", tier: comp.tier, reasons: comp.reasons },
          { status: 400 },
        )
      }
      // 批19C 搭子局广告严厉拦截：商业推广/引流词条一律 400（与合规红线并列）
      const buddyFlag =
        (body.bizParams as Record<string, unknown> | undefined)?.topologyMode === "buddy_meetup" ||
        body.topologyMode === "buddy_meetup"
      if (buddyFlag) {
        const { detectBuddyPromo } = await import("@/lib/contract/topology")
        const corpus = collectStrings(body).join(" ")
        const promo = detectBuddyPromo(corpus)
        if (promo.hit) {
          return NextResponse.json(
            { error: `搭子局仅限真实互助交友，检测到商业推广/引流内容（${promo.labels.join("、")}），请删除后重试`, code: "BUDDY_AD_BLOCKED", labels: promo.labels },
            { status: 400 },
          )
        }
      }
    }

    // 9 批防重三件套（服务端）：前端 clientRequestId 幂等键命中 → 直接返回既有单不重复写库；
    // 无键时同用户同标题同价 10 秒窗内重复提交同样返回既有单（防慢网双击/重试风暴）。
    // 查询失败（如测试替身/老库列差异）只告警放行，绝不阻断正常发单。
    let idemHit: NextResponse | null = null
    try {
      idemHit = await runIdempotencyGuard(svc, user.id, body)
    } catch (idemErr) {
      console.warn("[demands] idempotency guard skipped (fail-open):", idemErr)
    }
    if (idemHit) return idemHit

    async function runIdempotencyGuard(
      svc: SupabaseClient,
      userId: string,
      body: Record<string, unknown>,
    ): Promise<NextResponse | null> {
    const clientRequestId =
      typeof body.clientRequestId === "string" && body.clientRequestId && body.clientRequestId.length <= 80
        ? body.clientRequestId
        : null
    if (clientRequestId) {
      const { data: dupProto } = await svc
        .from("protocols")
        .select("id")
        .eq("demander_id", user.id)
        .eq("category_fields->>clientRequestId", clientRequestId)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle()
      if (dupProto?.id) {
        const { data: dupDemand } = await svc
          .from("demands")
          .select("id")
          .eq("protocol_id", dupProto.id)
          .maybeSingle()
        return NextResponse.json(
          { id: dupProto.id, demandId: dupDemand?.id ?? null, idempotent: true, custom: { customTotal: 0, publishFeeDue: 0, customPlatformDue: 0 } },
          { status: 200 },
        )
      }
    } else {
      const price = resolveDemandPrice(body)
      const titleGuess = (body.title as string | undefined) ?? (body.text ? undefined : undefined)
      if (price != null && titleGuess) {
        const since = new Date(Date.now() - 10_000).toISOString()
        const { data: recentDup } = await svc
          .from("demands")
          .select("id, protocol_id")
          .eq("demander_id", user.id)
          .eq("title", titleGuess)
          .eq("price", price)
          .gte("created_at", since)
          .order("created_at", { ascending: false })
          .limit(1)
          .maybeSingle()
        if (recentDup?.id) {
          return NextResponse.json(
            { id: recentDup.protocol_id, demandId: recentDup.id, idempotent: true, custom: { customTotal: 0, publishFeeDue: 0, customPlatformDue: 0 } },
            { status: 200 },
          )
        }
      }
    }
    return null
    }

    // 模块4 发单三门：短时冷却 + 时长缩放地板价硬卡 + 周免费额度/¥1 诚意金（幂等命中已在上游返回，不重复占额）
    {
      const cool = checkRateLimit(`demand-publish-cooldown:${user.id}`, { windowMs: 10_000, maxRequests: 8 })
      if (!cool.allowed) {
        return NextResponse.json({ error: "发布太频繁了，请稍等片刻再发下一单", code: "PUBLISH_COOLDOWN" }, { status: 429 })
      }
    }
    let validDepositId: string | null = null
    {
      const budgetForGate = resolveDemandPrice(body as Record<string, unknown>)
      if (budgetForGate != null && budgetForGate > 0) {
        const { suggestPrice } = await import("@/base/pricing/suggest-price")
        const guided = (((body.bizParams as Record<string, unknown> | undefined)?.domainFocus as Record<string, unknown> | undefined)?.guided ?? {}) as Record<string, string>
        const sug = suggestPrice({
          category: typeof body.category === "string" ? body.category : null,
          guidedValues: guided,
          note: typeof body.description === "string" ? body.description : null,
        })
        if (budgetForGate < sug.floorYuan) {
          return NextResponse.json(
            { error: `报价低于该类服务的最低保障价 ¥${sug.floorYuan}（已按服务时长折算），请调整预算后发布`, code: "PRICE_BELOW_FLOOR", floorYuan: sug.floorYuan, minYuan: sug.minYuan },
            { status: 403 },
          )
        }
      }
      // 批19C 会员周额度（双身份通用）：有效会员免费发单上限放大至 10 次/周（基础 3 次不变）
      let weekLimitOverride: number | undefined
      try {
        const { loadMembership } = await import("@/lib/membership/service")
        const mv = await loadMembership(svc, user.id)
        if (mv.active) weekLimitOverride = 10
      } catch { /* 会员表缺席按基础额度 */ }
      const { computePublishQuota } = await import("@/lib/demand/publish-deposit")
      const quota = await computePublishQuota(svc, user.id, Date.now(), weekLimitOverride)
      if (quota.depositRequired) {
        const depId = typeof body.publishDepositId === "string" ? body.publishDepositId : null
        if (!depId) {
          return NextResponse.json(
            { reason: "本周免费发单次数已用完，请先支付 ¥1 防刷诚意发布金：成交托管后自动原路退回，无人接单过期或主动撤单不退", code: "PUBLISH_DEPOSIT_REQUIRED", depositRequired: true },
            { status: 403 },
          )
        }
        const { data: dep } = await svc.from("demand_publish_deposits").select("id, status, demand_id").eq("id", depId).eq("user_id", user.id).maybeSingle()
        const depRow = dep as { status?: string; demand_id?: string | null } | null
        if (!depRow || depRow.status !== "paid" || depRow.demand_id) {
          return NextResponse.json({ reason: "诚意金记录无效或已被使用，请重新缴纳", code: "PUBLISH_DEPOSIT_INVALID" }, { status: 400 })
        }
        validDepositId = depId
      }
    }

    // R-0928-12 预约建单：未来时段 → BOOKED，否则 OPEN（既有）；非法时段 400。
    const { parseBookingFields } = await import("@/lib/demand/booking")
    const bookingParsed = parseBookingFields(
      body as Record<string, unknown>,
      Date.now(),
    )
    if (!bookingParsed.ok) {
      return NextResponse.json({ error: bookingParsed.error }, { status: 400 })
    }
    const booking =
      bookingParsed.timeslotStart != null && bookingParsed.timeslotEnd != null
        ? {
            status: bookingParsed.status,
            timeslotStart: bookingParsed.timeslotStart,
            timeslotEnd: bookingParsed.timeslotEnd,
          }
        : null

    // 批20 发单归因预检（建单前 400 拦截，零孤儿单）：直签须指定受邀服务方；家庭归因须为家庭成员。
    {
      const b20Biz = ((body.bizParams ?? {}) as Record<string, unknown>) ?? {}
      const b20DirectWanted = body.isDirectContract === true || b20Biz.isDirectContract === true
      const b20TargetRaw =
        typeof body.targetProviderId === "string" ? body.targetProviderId
        : typeof b20Biz.targetProviderId === "string" ? (b20Biz.targetProviderId as string)
        : null
      // 批20 D：直签受邀方支持填手机号（11 位）→ 服务端解析为用户 ID（号码不回显给前端）
      if (b20TargetRaw && /^1\d{10}$/.test(b20TargetRaw.trim())) {
        try {
          const { data: byPhone } = await svc.from("profiles").select("id").eq("phone", b20TargetRaw.trim()).maybeSingle()
          const resolvedId = (byPhone as { id?: string } | null)?.id
          if (resolvedId) {
            body.targetProviderId = resolvedId
            b20Biz.targetProviderId = resolvedId
          }
        } catch { /* 解析失败按原样走 UUID 归一（直签将 400） */ }
      }
      if (b20DirectWanted && !b20TargetRaw) {
        return NextResponse.json({ error: "自带直签通道须指定受邀服务方（targetProviderId）", code: "DIRECT_PROVIDER_REQUIRED" }, { status: 400 })
      }
      // 第2-2A刀防历史套利：双方此前已有平台撮合/成交（非直签）记录时禁走 4% 直签，逼回常规复约/定向。
      if (b20DirectWanted && b20TargetRaw) {
        try {
          const { normalizeUuid } = await import("@/lib/demand/targeted")
          const targetUuid = normalizeUuid(typeof body.targetProviderId === "string" ? body.targetProviderId : b20TargetRaw)
          if (targetUuid) {
            const { findDirectHistoryBlock } = await import("@/lib/demand/direct-contract-eligibility")
            if (await findDirectHistoryBlock(svc, { buyerId: user.id, providerId: targetUuid })) {
              return NextResponse.json({ error: "双方已有平台撮合记录，请直接发起常规复约或定向单", code: "DIRECT_CONTRACT_NOT_ELIGIBLE" }, { status: 409 })
            }
          }
        } catch { /* 历史核查异常不阻断直签创建（降级放行与家庭校验同口径） */ }
      }
      const b20GroupRaw =
        typeof body.accountGroupId === "string" ? body.accountGroupId
        : typeof b20Biz.accountGroupId === "string" ? (b20Biz.accountGroupId as string)
        : null
      if (b20GroupRaw) {
        try {
          const { data: gm } = await svc.from("group_members").select("id").eq("group_id", b20GroupRaw).eq("user_id", user.id).maybeSingle()
          if (!gm) {
            return NextResponse.json({ error: "你不是该家庭成员，无法以家庭名义发单", code: "HOUSEHOLD_NOT_MEMBER" }, { status: 400 })
          }
        } catch { /* 家庭表缺席不阻断普通发单 */ }
      }
    }

    const buddyFlagForCreate =
      (body.bizParams as Record<string, unknown> | undefined)?.topologyMode === "buddy_meetup" ||
      body.topologyMode === "buddy_meetup"
    // 批19C 免费额度必须建单前预检：建单后计数会把当前单计入而误拦第 2 次免费局，
    // 且额度不足时绝不能留下已落库的孤儿 demand。
    if (buddyFlagForCreate) {
      const { buddyDepositRequired } = await import("@/lib/contract/topology")
      const { buddyFreeUsedThisWeek } = await import("@/lib/contract/participants")
      const { loadMembership } = await import("@/lib/membership/service")
      const membership = await loadMembership(svc, user.id).catch(() => null)
      const quota = membership?.active ? 8 : 2
      const usedBeforeCreate = await buddyFreeUsedThisWeek(svc, user.id).catch(() => 0)
      const paidDeposit = body.buddyDepositPaid === true || body.buddyDepositYuan != null
      if (buddyDepositRequired({ usedThisWeek: usedBeforeCreate, quota, hasPaidDeposit: paidDeposit })) {
        return NextResponse.json(
          { error: "搭子免费额度已用完，请先缴纳 ¥1 防放鸽子诚意金", code: "BUDDY_DEPOSIT_REQUIRED" },
          { status: 403 },
        )
      }
    }
    const ensureBuddyCreatorSeat = async (demandId: string | null) => {
      if (!buddyFlagForCreate || !demandId) return
      const { buddyDepositYuan } = await import("@/lib/contract/topology")
      const deposit = buddyDepositYuan(resolveDemandPrice(body) ?? 0)
      const { error: seatError } = await svc.from("contract_participants").upsert(
        {
          demand_id: demandId,
          user_id: user.id,
          role: "demander",
          seat_index: 0,
          deposit_amount_yuan: deposit,
          escrow_status: "held",
        },
        { onConflict: "demand_id,role,seat_index" },
      )
      if (seatError) throw seatError
    }

    const { checkBuyerSanctionForDemand } = await import("@/lib/safety/buyer-sanctions")
    const buyerSanction = await checkBuyerSanctionForDemand(svc, user.id, body)
    if (buyerSanction.blocked) return NextResponse.json({ error: buyerSanction.code === "BUYER_ORDER_SUSPENDED" ? "您的账号因多次安全投诉核查已暂停发单，请联系平台复核" : "您的账号当前仅可发布纯线上订单，上门订单已受限，请联系平台复核", code: buyerSanction.code }, { status: 403 })
    if (body.text && !body.title) {
      const { classifyDemand } = await import("@/lib/demand/classifier")
      const info = await classifyDemand(body.text)

      const payload = await makeProtocolPayload(user.id, body, info as unknown as Record<string, unknown>)
      // P5a＋P7：先验（建单前，400 拦截，零孤儿单）。
      const pre = await validateCustom(svc, user.id, body, resolveDemandPrice(body, info as unknown as Record<string, unknown>) ?? 0)
      if (pre.validationError) {
        return NextResponse.json({ error: `定制项不满足最低价: ${pre.validationError}` }, { status: 400 })
      }
      const stageError = await validateStages(body)
      if (stageError) {
        return NextResponse.json({ error: stageError }, { status: 400 })
      }
      const created = await createProtocolWithDemand(
        svc, user.id, payload, body, info as unknown as Record<string, unknown>,
        { publishFeeDue: pre.publishFeeDue, customPlatformDue: pre.customPlatformDue },
        booking,
      )
      await ensureBuddyCreatorSeat(created.demandId)
      if (validDepositId && created.demandId) {
        const { linkPublishDepositToDemand } = await import("@/lib/demand/publish-deposit")
        await linkPublishDepositToDemand(svc, validDepositId, user.id, created.demandId).catch(() => false)
      }
      const protocol = created.protocol
      if (created.demandId) await insertCustomRows(svc, created.demandId, pre.rows)

      // P5a 定制行项：校验底价→落行项→计发布费应收（实收 P5b 在支付时并入）。
      const custom = { customTotal: pre.customTotal, publishFeeDue: pre.publishFeeDue, customPlatformDue: pre.customPlatformDue }

      revalidatePath('/demands')
      after(async () => {
        // 3B：匹配查 category_configs 须用归一 dbCategory（自由类目如「家政保洁」
        // 在模板表无行会直接抛错使匹配整链断裂——冒烟实测）
        const category = (info.dbCategory as string | undefined) ?? (info.category as string)
        if (category) await autoMatchProtocol(supabase, protocol!.id, category)
      })

      return NextResponse.json({ demand: { id: protocol.id, ...payload }, classified: info, custom }, { status: 201 })
    }

    const payload = await makeProtocolPayload(user.id, body)
    const pre = await validateCustom(svc, user.id, body, resolveDemandPrice(body) ?? 0)
    if (pre.validationError) {
      return NextResponse.json({ error: `定制项不满足最低价: ${pre.validationError}` }, { status: 400 })
    }
    const stageError = await validateStages(body)
    if (stageError) {
      return NextResponse.json({ error: stageError }, { status: 400 })
    }
    const created = await createProtocolWithDemand(
      svc, user.id, payload, body, undefined,
      { publishFeeDue: pre.publishFeeDue, customPlatformDue: pre.customPlatformDue },
      booking,
    )
    await ensureBuddyCreatorSeat(created.demandId)
    if (validDepositId && created.demandId) {
      const { linkPublishDepositToDemand } = await import("@/lib/demand/publish-deposit")
      await linkPublishDepositToDemand(svc, validDepositId, user.id, created.demandId).catch(() => false)
    }
    const protocol = created.protocol
    if (created.demandId) await insertCustomRows(svc, created.demandId, pre.rows)
    const custom = { customTotal: pre.customTotal, publishFeeDue: pre.publishFeeDue, customPlatformDue: pre.customPlatformDue }

    revalidatePath('/demands')
    after(async () => {
      const rawCategory = body.category as string
      if (rawCategory) {
        let category = rawCategory
        try {
          const { resolveDbCategory } = await import("@/lib/demand/classifier")
          category = resolveDbCategory(rawCategory)
        } catch { /* 回落原值 */ }
        await autoMatchProtocol(supabase, protocol!.id, category)
      }
    })

    // 模块8 发布直达：响应带 demandId（与幂等命中路径同口径），前端成功卡据此定位高亮新单
    return NextResponse.json({ id: protocol.id, demandId: created.demandId ?? null, custom }, { status: 201 })
  } catch (err) {
    console.error("Create demand error:", err)
    const msg = err instanceof Error ? err.message : String(err)
    return NextResponse.json({ error: msg }, { status: 500 })
  }
})

export const GET = withAuth(async (req, user) => {
  const supabase = await getRouteClient()
  const { searchParams } = new URL(req.url)
  const status = searchParams.get("status")

  let query = supabase.from('protocols').select('*').eq('demander_id', user.id)
  if (status) query = query.eq('status', status)
  query = query.order('created_at', { ascending: false }).limit(20)

  const { data: protocols, error } = await query
  if (error) throw error

  return NextResponse.json({ demands: protocols })
})
