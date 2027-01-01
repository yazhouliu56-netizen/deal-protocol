import { NextResponse } from "next/server"
import { withAuth } from "@/lib/api-auth"
import { getRouteClient } from "@/lib/supabase-route-client"
import { getServiceClient } from "@/lib/supabase-client"
import { DEMAND_STATUSES } from "@/lib/demand/state"
import { splitShareAmounts } from "@/lib/contract/topology"
import { hasVerifiedCertification } from "@/base/dispatch/cert-gate"
import { hasValidOnboardingExams, isOnboardingExamCategory } from "@/base/safety/onboarding-exams"
import { providerHasSlotConflict } from "@/lib/demand/slot-conflict-check"

export const POST = withAuth(async (req, user, ...args) => {
  const demandId = (await (args[0] as { params: Promise<{ id: string }> }).params).id
  const providerId = user.id
  // 模块2 A2 报价：可选请求体 { quoteAmount, quoteMessage }；无体即 A1 直签（兼容旧 grab）。
  const body = (await req.json().catch(() => ({}))) as { quoteAmount?: unknown; quoteMessage?: unknown }
  const quoteAmount =
    typeof body.quoteAmount === "number" && Number.isFinite(body.quoteAmount) && body.quoteAmount > 0
      ? Math.min(body.quoteAmount, 1_000_000)
      : body.quoteAmount === undefined
        ? null
        : -1
  if (quoteAmount === -1) {
    return NextResponse.json({ reason: "报价金额不合法", code: "QUOTE_INVALID" }, { status: 400 })
  }
  const supabase = await getRouteClient()
  const svc = getServiceClient()

  // P2-b 实名门禁（接单侧）：FULL 或存量宽限（与发单侧同一口径）。
  // 缺列降级：迁移未应用时回落旧 approved 口径（部署偏斜期不断流）。
  {
    const { checkVerificationGate } = await import("@/base/safe/verification")
    const FULL_COLS = "verification_status, phone_verified_at, verification_id_number, face_verified_at, created_at, is_online"
    const full = await supabase.from("profiles").select(FULL_COLS).eq("id", providerId).single()
    if (full.error && (full.error.code === "42703")) {
      const base = await supabase.from("profiles").select("verification_status, is_online").eq("id", providerId).single()
      if (base.error) {
        return NextResponse.json({ error: "查询用户信息失败" }, { status: 500 })
      }
      if ((base.data as { verification_status?: string } | null)?.verification_status !== "approved") {
        return NextResponse.json(
          { reason: "抢单失败：请先完成实名身份验证！", code: "VERIFICATION_REQUIRED" },
          { status: 403 },
        )
      }
      // 第1A刀离线门（缺列回落口径同判）：档案 is_online===false → fail-closed（未显式设值 undefined 不误伤）
      if ((base.data as { is_online?: unknown } | null)?.is_online === false) {
        return NextResponse.json(
          { reason: "抢单失败：当前账号已暂停接单或离线，请先确认安全后重新开启接单", code: "PROVIDER_OFFLINE" },
          { status: 403 },
        )
      }
    } else {
      if (full.error) {
        return NextResponse.json({ error: "查询用户信息失败" }, { status: 500 })
      }
      const gate = checkVerificationGate(
        (full.data ?? {}) as Parameters<typeof checkVerificationGate>[0],
        Date.now(),
      )
      if (!gate.allowed) {
        return NextResponse.json(
          { reason: `抢单失败：请先完成实名身份验证！（缺：${gate.missing.join("、")}）`, missing: gate.missing, code: "VERIFICATION_REQUIRED" },
          { status: 403 },
        )
      }
      // 第1A刀离线门：档案 is_online===false（SOS 双表停单口径）→ fail-closed 403；未显式设值不误伤
      if ((full.data as { is_online?: unknown } | null)?.is_online === false) {
        return NextResponse.json(
          { reason: "抢单失败：当前账号已暂停接单或离线，请先确认安全后重新开启接单", code: "PROVIDER_OFFLINE" },
          { status: 403 },
        )
      }
    }
  }

  // 第1A刀离线门（供给池口径）：任一类目行 is_online===false 同判停单；查询异常不误拦（档案门已前置）
  try {
    const { data: catRows } = await svc
      .from("provider_categories")
      .select("is_online")
      .eq("user_id", providerId)
    if (((catRows ?? []) as Array<{ is_online?: unknown }>).some((r) => r.is_online === false)) {
      return NextResponse.json(
        { reason: "抢单失败：当前账号已暂停接单或离线，请先确认安全后重新开启接单", code: "PROVIDER_OFFLINE" },
        { status: 403 },
      )
    }
  } catch {
    /* 类目池查询异常不误拦已通过档案门的账号 */
  }

  // 第 5 批收严：预审标 high 且无「已审核」证照 → 409。已审核 = ADMIN_APPROVED 标记 /
  // verified 结构化对象 / provider_qualifications.verified 任一；自由文本登记不计（防自封绕过）。
  try {
    const { data: skillRow } = await svc
      .from("profiles")
      .select("skills_risk_tier, verification_certificates")
      .eq("id", providerId)
      .maybeSingle();
    const sr = skillRow as {
      skills_risk_tier?: string | null;
      verification_certificates?: unknown;
    } | null;
    if (sr?.skills_risk_tier === "high" && !hasVerifiedCertification(sr.verification_certificates)) {
      let hasVerifiedQual = false;
      try {
        const { data: qualRows } = await svc
          .from("provider_qualifications")
          .select("verified")
          .eq("user_id", providerId);
        hasVerifiedQual = ((qualRows ?? []) as Array<{ verified?: unknown }>).some((q) => q.verified === true);
      } catch {
        /* 资质表缺席按未验证处理（标记路径已判不通过） */
      }
      if (!hasVerifiedQual) {
        return NextResponse.json(
          {
            reason: "高敏技能需先补充证照并通过审核后才能接单（技能预审标 high，自由文本登记不计）",
            code: "SKILLS_CERT_REQUIRED",
          },
          { status: 409 },
        );
      }
    }
  } catch {
    /* 技能门禁查询异常放行（tier 未知不误拦） */
  }

  // 第2B刀信用底线（与 matcher 降级池≥30 对齐）：有 credit_records 行且 base_score<30 → 403；
  // 无行新人/查询异常默认放行，绝不误伤（只拦确凿低分行，不合成底分误判）
  try {
    const { data: creditRow } = await svc.from("credit_records").select("base_score").eq("user_id", providerId).maybeSingle()
    const baseScore = (creditRow as { base_score?: unknown } | null)?.base_score
    if (typeof baseScore === "number" && baseScore < 30) {
      return NextResponse.json(
        { reason: `抢单失败：信用分暂时仅 ${baseScore} 分，未达到接单底线，请先恢复信用后再接单`, code: "CREDIT_SCORE_TOO_LOW" },
        { status: 403 },
      )
    }
  } catch {
    /* 信用行缺席/查询异常按无行放行 */
  }

  const { data: demandRow } = await supabase
    .from("demands")
    .select("id, demander_id, title, description, price, protocol_id, timeslot_start, timeslot_end, pre_authorized_channel, target_provider_id, created_at, topology_mode, demander_slots, provider_slots, is_zero_commission_buddy, matched_provider_id, account_group_id, is_direct_contract, demand_partner_org_id, supply_partner_org_id")
    .eq("id", demandId)
    .single()
  let demand = demandRow as {
    demander_id?: string; title?: string; description?: string | null;
    price?: number | null; protocol_id?: string | null;
    timeslot_start?: string | null; timeslot_end?: string | null;
    pre_authorized_channel?: string | null; target_provider_id?: string | null; created_at?: string | null;
    topology_mode?: string | null; demander_slots?: number | null; provider_slots?: number | null;
    is_zero_commission_buddy?: boolean | null; matched_provider_id?: string | null;
    account_group_id?: string | null; is_direct_contract?: boolean | null;
    demand_partner_org_id?: string | null; supply_partner_org_id?: string | null;
  } | null
  // 全站重整第6批收口修复：第1批 demands SELECT 收紧后，非当事方读不到已 ASSIGNED 的多席位单，
  // 第二席 topoMode 回落 one_to_one 必撞单人 CAS 400。路由读为空时以 service 客户端兜底读行
  // （本端点已鉴权且下方自接/席位/撞单/持证门禁全量执行，不改变任何放行口径）。
  if (!demand) {
    const { data: svcDemandRow } = await svc
      .from("demands")
      .select("id, demander_id, title, description, price, protocol_id, timeslot_start, timeslot_end, pre_authorized_channel, target_provider_id, created_at, topology_mode, demander_slots, provider_slots, is_zero_commission_buddy, matched_provider_id, account_group_id, is_direct_contract, demand_partner_org_id, supply_partner_org_id")
      .eq("id", demandId)
      .maybeSingle()
    demand = svcDemandRow as typeof demand
  }
  const topoMode = demand?.topology_mode ?? "one_to_one"
  const providerSlots = Math.max(1, Number(demand?.provider_slots ?? 1) || 1)
  // 批19C 审计修正：one_to_many 首席已占位时，后续服务方只能走 additional-seat 路径。
  let additionalSeat = false
  let additionalSeatIndex = 0
  let existingMultiContractId: string | null = null
  if (topoMode === "one_to_many" && demand) {
    const { data: takenRows } = await svc
      .from("contract_participants")
      .select("id, user_id, seat_index")
      .eq("demand_id", demandId)
      .eq("role", "provider")
      .order("seat_index", { ascending: true })
    const taken = takenRows ?? []
    const mine = taken.find((row: { user_id: string }) => row.user_id === providerId)
    if (mine) return NextResponse.json({ reason: "您已占用该单席位", code: "SEAT_ALREADY_TAKEN" }, { status: 409 })
    if (taken.length >= providerSlots) {
      return NextResponse.json({ reason: "该单席位已满", code: "SEATS_FULL" }, { status: 409 })
    }
    if (taken.length > 0) {
      additionalSeat = true
      additionalSeatIndex = taken.length
      const { data: existingContract } = await svc
        .from("contracts")
        .select("id")
        .eq("demand_id", demandId)
        .order("created_at", { ascending: true })
        .limit(1)
        .maybeSingle()
      existingMultiContractId = (existingContract as { id: string } | null)?.id ?? null
      if (!existingMultiContractId) {
        return NextResponse.json({ reason: "多席位主合同缺失，请联系平台", code: "MULTI_CONTRACT_MISSING" }, { status: 409 })
      }
    }
  }

  // 3B Task2 前置铁律：禁止需求方接自己发布的单（自接自单 403）。
  if (demand?.demander_id && demand.demander_id === providerId) {
    return NextResponse.json(
      { reason: "不能接自己发布的单", code: "SELF_GRAB_FORBIDDEN" },
      { status: 403 },
    )
  }

  // 模块2 模式 B：多人报价比选单禁止单方直抢锁死，引导走报价接口。
  let demandQuoteMode: string | null = null
  let demandBizParams: Record<string, unknown> = {}
  let demandStartsAt: string | null = null
  let demandDurationMinutes: number | null = null
  let onboardingSignals: Array<string | null | undefined> = []
  if (demand?.protocol_id) {
    try {
      const { data: protoMode } = await svc
        .from("protocols")
        .select("category_fields, category")
        .eq("id", demand.protocol_id)
        .maybeSingle()
      const cfRow = (protoMode as { category_fields?: Record<string, unknown> } | null)?.category_fields ?? {}
      onboardingSignals = [
        (protoMode as { category?: string | null } | null)?.category,
        typeof cfRow.category === "string" ? cfRow.category : null,
        typeof cfRow.ammoId === "string" ? cfRow.ammoId : null,
        typeof cfRow.templateId === "string" ? cfRow.templateId : null,
        typeof ((cfRow.bizParams ?? {}) as Record<string, unknown>).category === "string"
          ? (((cfRow.bizParams ?? {}) as Record<string, unknown>).category as string)
          : null,
      ]
      const bp = ((cfRow.bizParams ?? {}) as Record<string, unknown>)
      demandBizParams = bp
      demandStartsAt = typeof cfRow.startsAt === "string" ? cfRow.startsAt : typeof bp.startsAt === "string" ? bp.startsAt : null
      const durRaw = bp.durationMinutes ?? cfRow.durationMinutes
      demandDurationMinutes = typeof durRaw === "number" && durRaw > 0 ? durRaw : null
      demandQuoteMode = typeof bp.quoteMode === "string" ? bp.quoteMode : null
      if (bp.quoteMode === "B") {
        return NextResponse.json(
          { reason: "该单为多人报价比选模式，请提交报价方案等待买家选择", code: "QUOTE_MODE_MULTI" },
          { status: 409 },
        )
      }
    } catch {
      /* 模式读取失败不阻断 A1/A2 主链 */
    }
  }

  // 第2-3A刀考核门：仅 elder_companion/care_companion 类目须双证齐全未过期（红线必考+共情面试），
  // 其余类目（含 high 通用单）零影响；缺任一/已过期 → 403（类目信号缺席不触发）。
  if (demand && isOnboardingExamCategory(onboardingSignals)) {
    let examQuals: unknown = [];
    try {
      const { data: qualRows } = await svc
        .from("provider_qualifications")
        .select("qualification_type, verified, expires_at")
        .eq("user_id", providerId);
      examQuals = qualRows ?? [];
    } catch {
      examQuals = [];
    }
    if (!hasValidOnboardingExams(examQuals, Date.now())) {
      return NextResponse.json(
        { reason: "该类目须先在技能中心完成 5 题红线必考与 AI 共情模拟面试", code: "ONBOARDING_EXAM_REQUIRED" },
        { status: 403 },
      )
    }
  }

  // 批12 定向邀约保护：24h 保护期内仅目标服务方可接单（列或 bizParams 任一携带；期满自动转公开）
  const targetProviderId = demand?.target_provider_id ?? (typeof demandBizParams.targetProviderId === "string" ? demandBizParams.targetProviderId : null)
  if (targetProviderId && targetProviderId !== providerId) {
    try {
      const { isTargetProtected } = await import("@/lib/demand/targeted")
      if (isTargetProtected(demand?.created_at ?? null, Date.now())) {
        return NextResponse.json(
          { reason: "该单为定向邀约，保护期内仅受邀服务方可以接单；对方主动转为公开或保护期结束后可接", code: "TARGET_ONLY" },
          { status: 409 },
        )
      }
    } catch {
      /* 保护判定异常放行 */
    }
  }

  // 撞单保护（第 5 批统一口径）：候选窗经唯一纯函数推导（含 startsAt-only 单）；
  // 与该服务者任一在途/预约单重叠 → 409；冲突查库异常 fail-closed 拒绝接单（不再静默放行）。
  try {
    const conflict = await providerHasSlotConflict(svc, providerId, {
      timeslot_start: demand?.timeslot_start ?? null,
      timeslot_end: demand?.timeslot_end ?? null,
      startsAt: demandStartsAt,
      durationMinutes: demandDurationMinutes,
    })
    if (conflict) {
      return NextResponse.json(
        { reason: "接单失败：该时段已有履约单（撞单保护），请先完成或取消已有订单", code: "SLOT_CONFLICT" },
        { status: 409 },
      )
    }
  } catch {
    return NextResponse.json(
      { reason: "接单失败：时段冲突校验暂时不可用，请稍后再试", code: "SLOT_CHECK_FAILED" },
      { status: 409 },
    )
  }

  // R1 互刷环：同对 30 天已结算≥3 → 409（查询异常放行，见库注释）。
  if (demand?.demander_id) {
    const { checkMutualBrushPair } = await import("@/lib/gang-rules")
    const brush = await checkMutualBrushPair(svc, demand.demander_id, providerId, Date.now())
    if (brush.hit) {
      return NextResponse.json(
        { reason: "抢单失败：与该合作方近期交易频繁，请稍后再试", code: "MUTUAL_BRUSH_SUSPECT" },
        { status: 409 },
      )
    }
  }

  // 批15 拉黑双向屏蔽：任一方拉黑即禁接单（复约定向同样走本门）
  if (demand?.demander_id) {
    try {
      const { isBlockedEither } = await import("@/lib/safety/blocks")
      if (await isBlockedEither(svc, demand.demander_id, providerId)) {
        return NextResponse.json(
          { reason: "你们已互相拉黑，无法接单", code: "BLOCKED_PAIR" },
          { status: 403 },
        )
      }
    } catch {
      /* 拉黑表缺席不拦接单 */
    }
  }

  // 见面武装输入（首单＋入户；失败回落 standard，通知包兜底感知）。
  let firstOrder = false
  let cluster: string | undefined
  try {
    const { data: prior } = await svc
      .from("contracts")
      .select("id")
      .eq("provider_id", providerId)
      .limit(1)
    firstOrder = !prior || (prior as unknown[]).length === 0
  } catch {
    /* 回落 standard */
  }
  try {
    const { getAmmoById, resolveAmmoByFreeText } = await import("@/ammo/registry")
    const hit = resolveAmmoByFreeText(String(demand?.title ?? ""))
    if (hit) cluster = getAmmoById(hit.ammoId).supplyCluster
  } catch {
    /* 解析失败按非入户处理 */
  }
  const { evaluateMeetupArming } = await import("@/base/safe/meetup-guard")
  const arming = evaluateMeetupArming({
    isFirstOrder: firstOrder,
    hourOfDay: new Date().getHours(),
    homeAccess: cluster === "C2_IN_HOME",
  })

  // R-0928-12：预约单可提前接（锁定时段，撞单门已在上游执行）。
  // 批19C 审计修正：one_to_many 的 additional seat 不走单人 ASSIGNED 状态机。
  const { data: updated, error } = additionalSeat
    ? { data: [{ city_tier: 2 }], error: null }
    : await supabase
      .from("demands")
      .update({
        status: DEMAND_STATUSES.ASSIGNED,
        matched_provider_id: providerId,
      })
      .eq("id", demandId)
      .in("status", [DEMAND_STATUSES.OPEN, DEMAND_STATUSES.BOOKED])
      // 列级 SELECT 回收后裸 select()（*）会 permission denied：只返回白名单列（city_tier 供 ETA 快照读）。
      .select("id, status, matched_provider_id, city_tier")

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 })
  }

  if (!updated || updated.length === 0) {
    return NextResponse.json(
      { reason: "该单已被其他师傅接单" },
      { status: 400 },
    )
  }

  // 模块5：回填协议行服务方（此前恒空→服务方按 RLS 读不到协议行，线上标记/精确地址对其不可见）
  // additional seat 不覆写首席，协议行可见性由席位合同链补齐。
  if (demand?.protocol_id && !additionalSeat) {
    await svc
      .from("protocols")
      .update({ provider_id: providerId })
      .eq("id", demand.protocol_id)
      .then(() => {}, () => {});
  }

  // P6 ETA 快照锁定（平台预估，不可操纵；失败不阻断接单，取消时回落档默认）。
  if (!additionalSeat) try {
    const { getConfig } = await import("@/lib/platform/config")
    const cfg = await getConfig()
    const row = (updated[0] ?? {}) as { city_tier?: number }
    const tier = row.city_tier === 1 ? "tier1" : row.city_tier === 3 ? "tier3" : "tier2"
    const etaMin = cfg.fees.cancelBenchmark?.[tier]?.etaMin ?? 25
    await supabase
      .from("demands")
      .update({ estimated_arrival_min: etaMin, assigned_at: new Date().toISOString(), city_tier: row.city_tier ?? 2 })
      .eq("id", demandId)
  } catch {
    /* ETA 快照失败不阻断接单 */
  }

  // 3B Task2：接单瞬间双保险生成《智能协议》并建正式合同+分期行（模块2 起经助手与报价选定共用）。
  // 生成本身永不抛错（builder 内兜底）；落库失败则补偿回滚接单（需求回 OPEN）并 500。
  // 批19C 审计修正：每席位独立合同（金额=本席份额，余数归首席），各自走既有托管/结算生命周期；
  // 不再与首席共用合同行（共用会让第二服务方无自己合同、份额无托管背书）。
  let contractId: string | null = null
  let agreementSource: string | null = null
  const splitSeatShareForAssign = () => {
    const total = Number(demand?.price ?? 0) || 0
    const shares = splitShareAmounts(total, providerSlots)
    return shares[additionalSeat ? additionalSeatIndex : 0] ?? 0
  }
  const seatShareForContract: number | null =
    topoMode === "one_to_many"
      ? additionalSeat && quoteAmount != null
        ? quoteAmount
        : splitSeatShareForAssign()
      : null
  try {
    const { createContractForDemand } = await import("@/lib/contract/create-from-demand")
    const created = await createContractForDemand(
      (demand ?? { id: demandId }) as Parameters<typeof createContractForDemand>[0],
      providerId,
      quoteAmount != null
        ? {
            amountYuanOverride: quoteAmount,
            negotiationStatus: "PENDING_COUNTERPARTY_CONFIRM",
            negotiationRound: 1,
            sourceMode: "A2_QUOTE",
            modifiedBy: providerId,
            modifyReason: typeof body.quoteMessage === "string" ? body.quoteMessage.slice(0, 500) : null,
            // 模块3 P0：字段名统一 amountYuan（与 computeTermsDiff/保持原约还原口径一致）
            termsDiff: [
              {
                field: "amountYuan",
                label: "服务方报价（金额）",
                before: Number(demand?.price ?? 0) || 0,
                after: quoteAmount,
                changeType: "modified",
              },
            ],
          }
        : topoMode === "one_to_many"
          ? { sourceMode: "A1_DIRECT", seatShareYuan: seatShareForContract ?? splitSeatShareForAssign() }
          : { sourceMode: "A1_DIRECT" },
    )
    contractId = created.contractId
    agreementSource = created.agreementSource
    // 批19C 多席位落席：1:N 每席位独立合同行（金额=席位份额）、席位行与本合同绑定独立计账；
    // buddy 搭子局双方守约金托管（发出方份额由发单侧席位行承载，接单方份额在此占席托管）。
    try {
      const topoModeRow = (demand as { topology_mode?: string | null } | null)?.topology_mode ?? "one_to_one"
      if (topoModeRow === "one_to_many" && contractId) {
        const { splitShareAmounts } = await import("@/lib/contract/topology")
        const total = Number(demand?.price ?? 0) || 0
        const shares = splitShareAmounts(total, providerSlots)
        const { data: takenRows } = await svc
          .from("contract_participants")
          .select("id, user_id, seat_index")
          .eq("demand_id", demandId)
          .eq("role", "provider")
          .order("seat_index", { ascending: true })
        const taken = takenRows ?? []
        const seatIndex = additionalSeat ? taken.length : 0
        if (seatIndex < providerSlots) {
          const { error: seatError } = await svc.from("contract_participants").upsert(
            {
              demand_id: demandId,
              contract_id: contractId,
              user_id: providerId,
              role: "provider",
              seat_index: seatIndex,
              share_amount_yuan: seatShareForContract ?? shares[seatIndex] ?? 0,
              escrow_status: "held",
            },
            { onConflict: "demand_id,role,seat_index" },
          )
          if (seatError) throw seatError
        }
      } else if (topoModeRow === "buddy_meetup" && contractId) {
        const { buddyDepositYuan } = await import("@/lib/contract/topology")
        const deposit = buddyDepositYuan(demand?.price ?? 0)
        const { error: seatError } = await svc.from("contract_participants").upsert(
          {
            demand_id: demandId,
            contract_id: contractId,
            user_id: providerId,
            role: "provider",
            seat_index: 0,
            share_amount_yuan: 0,
            deposit_amount_yuan: deposit,
            escrow_status: "held",
          },
          { onConflict: "demand_id,role,seat_index" },
        )
        if (seatError) throw seatError
      }
    } catch (seatErr) {
      console.warn("[assign] topology seat skipped:", seatErr instanceof Error ? seatErr.message : String(seatErr))
      if (topoMode === "one_to_many" || topoMode === "buddy_meetup") throw seatErr
    }
  } catch (contractBuildErr) {
    console.error("[assign] smart contract creation failed, rolling back grab:", contractBuildErr)
    // additional seat 失败绝不回滚首席的 ASSIGNED：只摘除本席位未成合同行（无合同则无可摘）
    if (!additionalSeat) try {
      await supabase
        .from("demands")
        .update({ status: DEMAND_STATUSES.OPEN, matched_provider_id: null, assigned_at: null })
        .eq("id", demandId)
        .eq("status", DEMAND_STATUSES.ASSIGNED)
    } catch { /* 回滚失败留痕由上方 error 日志承载 */ }
    return NextResponse.json(
      { error: "合同创建失败，请稍后重试", code: "CONTRACT_CREATE_FAILED" },
      { status: 500 },
    )
  }

  // 批12 A1 极速预授权直签：建约后立即原子进 HELD（失败回落待付款原流程，不阻断接单成功）
  let preauthorizedHeld = false
  if (contractId && quoteAmount == null) {
    try {
      const { isPreauthEligible, applyPreauthorizedHeld } = await import("@/lib/contract/preauth")
      const channel = demandBizParams.preAuthorized === true && process.env.NODE_ENV !== "production"
        ? "mock"
        : (demand?.pre_authorized_channel ?? (demandBizParams.preAuthorized === true ? (process.env.PAYMENT_CHANNEL || "mock") : null))
      if (channel && isPreauthEligible({ quoteMode: demandQuoteMode, channel, hasQuoteAmount: false })) {
        const heldRes = await applyPreauthorizedHeld(svc, {
          contractId,
          customerId: demand?.demander_id ?? null,
          providerId,
          demandId,
          channel,
        })
        preauthorizedHeld = heldRes.held
      }
    } catch (e) {
      console.warn("[assign] preauthorized held failed (fallback to pending payment):", e instanceof Error ? e.message : String(e))
    }
  }

  // 批12 周期契约：第 1 期合同建立同时落 recurring_plans（失败不阻断成单）
  if (contractId && !additionalSeat && demandBizParams.recurring && typeof demandBizParams.recurring === "object") {
    try {
      const { createRecurringPlanForContract } = await import("@/lib/recurring/plans")
      await createRecurringPlanForContract(svc, {
        contractId,
        demandId,
        customerId: demand?.demander_id ?? null,
        providerId,
        title: String(demand?.title ?? "周期服务"),
        category: String((demandBizParams as { category?: unknown }).category ?? demand?.title ?? ""),
        amountPerCycle: Number(demand?.price ?? 0),
        recurring: demandBizParams.recurring as { frequency?: unknown; totalCycles?: unknown },
      })
    } catch (e) {
      console.warn("[assign] recurring plan create skipped:", e instanceof Error ? e.message : String(e))
    }
  }

  // 见面安全包：首单或入户（C2）→ 双向安全须知＋metric（零 DDL/UI 改动；失败静默）。
  // 夜单只进响应武装位（本地横幅＋隐私会话），不推通知（防夜间高频打扰）。
  try {
    const { meetupSafetyPackage } = await import("@/lib/gang-rules")
    const pack = meetupSafetyPackage({ isFirstOrder: firstOrder, supplyCluster: cluster })
    if (pack.send && demand?.demander_id) {
      const tag = pack.reasons.join("＋")
      const tip = `首次合作安全包（${tag}）：①尽量选公共场所见面 ②保持电话畅通 ③先到安全中心完善紧急联系人 ④紧急情况用 SOS 一键报警`
      await svc.from("notifications").insert([
        { user_id: providerId, title: "接单成功 · 安全须知", content: tip, type: "safety" },
        { user_id: demand.demander_id, title: "已接单 · 安全须知", content: tip, type: "safety" },
      ])
      await svc.from("metric_events").insert({
        name: "risk.meetup_safety",
        value: 1,
        tags: { reasons: tag, provider: providerId },
      })
    }
  } catch {
    /* 安全包失败不阻断接单 */
  }

  // 第 2 切片轻触发（非阻塞，吞错）：合同已生成时提醒需求方并同步管家待托管卡；原返回体不变。
  if (contractId && demand?.demander_id) {
    try {
      const { triggerConciergeForDemander } = await import("@/lib/concierge/cloud-sync")
      void triggerConciergeForDemander(svc, demand.demander_id, {
        kind: "contract",
        demandTitle: String(demand?.title ?? "委托"),
        amountYuan: Number(demand?.price ?? 0) || undefined,
        contractId,
      }).catch(() => {})
    } catch {
      /* 管家同步失败不影响接单结论 */
    }
  }

  return NextResponse.json(
    {
      success: true,
      demanderId: demand?.demander_id ?? null,
      meetupGuard: arming,
      contractId,
      agreementSource,
      preauthorizedHeld,
    },
    { status: 200 },
  )
})

