import { getServiceClient } from "@/lib/supabase-client";
import { computePaymentDeadlineIso } from "@/lib/contract/payment-deadline";

/**
 * 模块2 合同创建助手：接单瞬间双保险生成《智能协议》并建正式合同+分期行。
 * 由 assign 内联块抽出（行为等价），供 A1 直签 / A2 带报价待确认 / B 选定报价 三路共用。
 * 生成本身永不抛错（builder 内兜底）；落库失败抛错由调用方补偿回滚。
 */
export interface CreateContractDemandInput {
  id: string;
  demander_id?: string | null;
  title?: string | null;
  description?: string | null;
  price?: number | null;
  protocol_id?: string | null;
  topology_mode?: string | null;
  demander_slots?: number | null;
  provider_slots?: number | null;
  is_zero_commission_buddy?: boolean | null;
  /** 批20：家庭归因 / 自带直签通道 / 双侧合作组织归因（demands 列透传，缺席按普通单） */
  account_group_id?: string | null;
  is_direct_contract?: boolean | null;
  demand_partner_org_id?: string | null;
  supply_partner_org_id?: string | null;
}

export interface CreateContractOptions {
  amountYuanOverride?: number | null;
  /** 批19C 多席位合同金额按席位份额建约；缺省兼容旧总额口径。 */
  seatShareYuan?: number | null;
  negotiationStatus?: string;
  modifiedBy?: string | null;
  termsDiff?: unknown[] | null;
  /** 模块3 合同来源模式：A1_DIRECT / A2_QUOTE / B_SELECTED_QUOTE（写入 terms.sourceMode 供页头版本标签）。 */
  sourceMode?: string;
  /** 模块3 协商轮次（A2 报价待确认即占第 1 轮）。 */
  negotiationRound?: number;
  /** 模块3 修改/报价理由（落 modify_reason 供买家决策展示）。 */
  modifyReason?: string | null;
}

export async function createContractForDemand(
  demand: CreateContractDemandInput,
  providerId: string,
  opts: CreateContractOptions = {},
): Promise<{ contractId: string; agreementSource: string }> {
  const svc = getServiceClient();

  const { data: protoRow } = demand.protocol_id
    ? await svc
        .from("protocols")
        .select("category_fields, core_fields, category")
        .eq("id", demand.protocol_id)
        .maybeSingle()
    : { data: null };
  const proto = protoRow as {
    category_fields?: Record<string, unknown> | null;
    core_fields?: Record<string, unknown> | null;
    category?: string | null;
  } | null;
  const catFields = proto?.category_fields ?? {};
  const { generateSmartAgreement } = await import("@/lib/contract-builder");
  const { data: custProf } = demand.demander_id
    ? await svc.from("profiles").select("name").eq("id", demand.demander_id).maybeSingle()
    : { data: null };
  const { data: provProf } = await svc
    .from("profiles")
    .select("name")
    .eq("id", providerId)
    .maybeSingle();
  let deadlineHours = 24;
  try {
    const { getConfig } = await import("@/lib/platform/config");
    const cfg = await getConfig();
    const h = (cfg.fees as unknown as Record<string, unknown>)?.paymentDeadlineHours;
    if (typeof h === "number" && Number.isFinite(h) && h > 0) deadlineHours = h;
  } catch {
    /* 配置缺席回落默认 24h */
  }

  // 批19C 拓扑列权威源（demands 表列优先，缺席回落 bizParams）；写入 terms.topologyMode 供页头与结算分流
  const topoFromDemand = (demand as { topology_mode?: string | null }).topology_mode ?? null;

  const agreement = await generateSmartAgreement({
    demandTitle: String(demand.title ?? "服务订单"),
    description: String(demand.description ?? proto?.core_fields?.description ?? ""),
    category: proto?.category ?? (typeof catFields.category === "string" ? catFields.category : demand.title ?? null),
    bizParams: (catFields.bizParams as Record<string, unknown>) ?? null,
    startsAt: typeof catFields.startsAt === "string" ? catFields.startsAt : null,
    amountYuan: opts.seatShareYuan ?? opts.amountYuanOverride ?? (Number(demand.price ?? catFields.budget ?? 0) || 0),
    stages: (Array.isArray(catFields.stages) ? catFields.stages : []) as Parameters<
      typeof generateSmartAgreement
    >[0]["stages"],
    ammoId: typeof catFields.ammoId === "string" ? catFields.ammoId : null,
    customerName: (custProf as { name?: string } | null)?.name ?? null,
    providerName: (provProf as { name?: string } | null)?.name ?? null,
  });

  if (opts.sourceMode) agreement.terms.sourceMode = opts.sourceMode;
  try {
    const { normalizeTopologyMode, clampSlots } = await import("@/lib/contract/topology");
    const bpTopo = ((catFields.bizParams ?? {}) as Record<string, unknown>).topologyMode;
    const topoMode = normalizeTopologyMode(topoFromDemand ?? bpTopo);
    if (topoMode !== "one_to_one") {
      agreement.terms.topologyMode = topoMode;
      agreement.terms.demanderSlots = clampSlots((demand as { demander_slots?: number | null }).demander_slots ?? ((catFields.bizParams as Record<string, unknown>)?.demanderSlots), 1);
      agreement.terms.providerSlots = clampSlots((demand as { provider_slots?: number | null }).provider_slots ?? ((catFields.bizParams as Record<string, unknown>)?.providerSlots), 1);
    }
  } catch {
    /* 拓扑快照失败按 1:1（默认兼容） */
  }

  // 批19B 材料模式 + 检测费快照（发单 bizParams → terms，后续全文重生成同源；只认三模式白名单）
  try {
    const bp = (catFields.bizParams ?? {}) as Record<string, unknown>;
    const mode = bp.materialMode;
    if (mode === "labor_only" || mode === "all_inclusive" || mode === "inspect_first") {
      agreement.terms.materialMode = mode;
      const feeRaw = Number(bp.inspectionFeeYuan ?? 0);
      const fee = Number.isFinite(feeRaw) && feeRaw > 0 ? Math.min(Math.round(feeRaw * 100) / 100, agreement.terms.amountYuan || feeRaw) : mode === "inspect_first" ? 50 : 0;
      agreement.terms.inspectionFeeYuan = fee;
      const { buildContractMarkdownFromTerms } = await import("@/lib/contract-builder");
      agreement.markdown = buildContractMarkdownFromTerms(
        agreement.terms,
        String(demand.description ?? proto?.core_fields?.description ?? ""),
      );
    }
  } catch (e) {
    console.warn("[create-from-demand] material mode snapshot skipped:", e instanceof Error ? e.message : String(e));
  }

  // 批17B 质保天数快照：建约时按当时模板 warrantyDays 锁进 terms（后续模板改值不追溯本单，护栏2）；
  // 快照后确定性重生成全文使质保条款与数字同源。失败不阻断建约（回落无质保）。
  // 批20：家庭护航会员单（本人或同组持卡人有效）质保 +30 天并落双倍保障快照标识。
  let householdWarrantyBonusDays = 0;
  try {
    const { loadTemplateConfigByAmmoId, findTemplateConfigByText } = await import("@/lib/ammo/template-config");
    const tpl =
      (agreement.terms.ammoId ? await loadTemplateConfigByAmmoId(svc, agreement.terms.ammoId) : null) ??
      (await findTemplateConfigByText(svc, proto?.category ?? agreement.terms.category));
    const warrantyDays = tpl?.warrantyDays ?? 0;
    try {
      if (demand.account_group_id && demand.demander_id) {
        const { hasHouseholdMembership } = await import("@/lib/membership/service");
        const { HOUSEHOLD_WARRANTY_BONUS_DAYS } = await import("@/lib/membership/core");
        if (await hasHouseholdMembership(svc, demand.demander_id, demand.account_group_id)) {
          householdWarrantyBonusDays = HOUSEHOLD_WARRANTY_BONUS_DAYS;
        }
      }
    } catch { /* 家庭会员判定缺席按无加成 */ }
    const effectiveWarrantyDays = warrantyDays + householdWarrantyBonusDays;
    if (effectiveWarrantyDays > 0) {
      agreement.terms.warrantyDays = effectiveWarrantyDays;
      if (householdWarrantyBonusDays > 0) {
        agreement.terms.householdWarrantyBonusDays = householdWarrantyBonusDays;
        agreement.terms.householdMemberDoubleProtection = true;
      }
      const { buildContractMarkdownFromTerms } = await import("@/lib/contract-builder");
      agreement.markdown = buildContractMarkdownFromTerms(
        agreement.terms,
        String(demand.description ?? proto?.core_fields?.description ?? ""),
      );
    }
  } catch (e) {
    console.warn("[create-from-demand] warranty snapshot skipped:", e instanceof Error ? e.message : String(e));
  }

  // 批11 三维抽佣快照：按整单金额+类目+风险等级现算佣金写入条款（结算分摊/预计到账读快照同源）。
  // 计算失败不阻断建约；markdown 随快照确定性重生成（抽佣数字与结算一致）。
  // 批20 四维扩展：直签/搭子/材料实票/复约次数/高纠纷风险一并算入快照，结算侧凭快照分摊不复算口径漂移。
  let resolvedSupplyOrgId: string | null = demand.supply_partner_org_id ?? null;
  try {
    const { resolveCommissionForAmount } = await import("@/lib/pricing/commission-resolve");
    const { buildContractMarkdownFromTerms } = await import("@/lib/contract-builder");
    let riskTier: string | null = null;
    try {
      const { data: riskRow } = await svc.from("protocols").select("risk_tier").eq("id", demand.protocol_id ?? "").maybeSingle();
      riskTier = (riskRow as { risk_tier?: string | null } | null)?.risk_tier ?? null;
    } catch { /* 风险列缺席按类目判定 */ }
    let repeatCount = 0;
    let highDisputeRisk = false;
    try {
      if (demand.demander_id) {
        const settledQuery = await svc
          .from("contracts")
          .select("id", { count: "exact", head: true })
          .eq("customer_id", demand.demander_id)
          .eq("provider_id", providerId)
          .eq("fund_status", "SETTLED");
        repeatCount = settledQuery.count ?? 0;
        const { data: pairRows } = await svc
          .from("contracts")
          .select("id")
          .eq("customer_id", demand.demander_id)
          .eq("provider_id", providerId)
          .limit(50);
        const pairIds = ((pairRows ?? []) as Array<{ id?: string }>).map((r) => r.id).filter((v): v is string => typeof v === "string");
        if (pairIds.length > 0) {
          const disputeQuery = await svc.from("disputes").select("id", { count: "exact", head: true }).in("contract_id", pairIds);
          highDisputeRisk = (disputeQuery.count ?? 0) >= 2;
        }
      }
    } catch { /* 复约口径缺席按首单 */ }
    try {
      if (!resolvedSupplyOrgId) {
        const { resolveOrgIdForProvider } = await import("@/lib/partner/service");
        resolvedSupplyOrgId = await resolveOrgIdForProvider(svc, providerId);
      }
    } catch { /* 供给组织解析缺席按无归因 */ }
    const bpForMaterial = (catFields.bizParams ?? {}) as Record<string, unknown>;
    const extraMaterialRaw = Number(bpForMaterial.extraMaterialYuan ?? 0);
    const extraMaterialYuan = Number.isFinite(extraMaterialRaw) && extraMaterialRaw > 0 ? extraMaterialRaw : null;
    const topoModeForBuddy = (agreement.terms as { topologyMode?: string }).topologyMode;
    const resolved = await resolveCommissionForAmount({
      amountYuan: agreement.terms.amountYuan,
      category: proto?.category ?? agreement.terms.category,
      riskTier,
      isDirectContract: demand.is_direct_contract === true || undefined,
      isZeroCommissionBuddy: demand.is_zero_commission_buddy === true || topoModeForBuddy === "buddy_meetup" || undefined,
      extraMaterialYuan,
      repeatCount: repeatCount || undefined,
      highDisputeRisk: highDisputeRisk || undefined,
      svc,
    });
    agreement.terms.commission = {
      ...agreement.terms.commission,
      platform: resolved.effectiveRate,
      commissionYuan: resolved.commissionYuan,
      effectiveRate: resolved.effectiveRate,
      capped: resolved.capped,
      valueType: resolved.valueType,
      scene: resolved.scene,
      isDirectContract: resolved.directContract,
      commissionableYuan: resolved.commissionableYuan,
      materialExcludedYuan: resolved.materialExcludedYuan,
      repeatCount,
      highDisputeRisk,
    };
    agreement.markdown = buildContractMarkdownFromTerms(
      agreement.terms,
      String(demand.description ?? proto?.core_fields?.description ?? ""),
    );
  } catch (e) {
    console.warn("[create-from-demand] commission snapshot skipped:", e instanceof Error ? e.message : String(e));
  }
  const startsAtMs = typeof catFields.startsAt === "string" ? Date.parse(catFields.startsAt) : null;

  const { data: contractRow, error: contractErr } = await svc
    .from("contracts")
    .insert({
      demand_id: demand.id,
      customer_id: demand.demander_id ?? null,
      provider_id: providerId,
      protocol_id: agreement.terms.protocolDefId,
      ammo_id: agreement.terms.ammoId,
      fund_status: "PENDING_HELD",
      negotiation_status: opts.negotiationStatus ?? "DRAFT",
      negotiation_round: opts.negotiationRound ?? 0,
      ...(opts.modifiedBy ? { modified_by: opts.modifiedBy } : {}),
      ...(opts.modifyReason ? { modify_reason: opts.modifyReason } : {}),
      ...(opts.termsDiff ? { terms_diff: opts.termsDiff } : {}),
      amount: agreement.terms.amountYuan,
      // 批19C 拓扑列落合同行（默认 1:1 存量同值）
      ...(() => {
        const t = agreement.terms as { topologyMode?: string };
        const d = demand as { topology_mode?: string | null; demander_slots?: number | null; provider_slots?: number | null; is_zero_commission_buddy?: boolean | null };
        const mode = t.topologyMode ?? d.topology_mode ?? "one_to_one";
        if (mode === "one_to_one") return {};
        return {
          topology_mode: mode,
          demander_slots: (agreement.terms as { demanderSlots?: number }).demanderSlots ?? d.demander_slots ?? 1,
          provider_slots: (agreement.terms as { providerSlots?: number }).providerSlots ?? d.provider_slots ?? 1,
          is_zero_commission_buddy: mode === "buddy_meetup" || d.is_zero_commission_buddy === true,
        };
      })(),
      // 批20 归因列落合同行（家庭/直签/双侧组织；缺席不写键，老库零漂移）
      ...(demand.account_group_id ? { account_group_id: demand.account_group_id } : {}),
      ...(demand.is_direct_contract === true ? { is_direct_contract: true } : {}),
      ...(demand.demand_partner_org_id ? { demand_partner_org_id: demand.demand_partner_org_id } : {}),
      ...(resolvedSupplyOrgId ? { supply_partner_org_id: resolvedSupplyOrgId } : {}),
      ...(householdWarrantyBonusDays > 0 ? { household_warranty_bonus_days: householdWarrantyBonusDays } : {}),
      terms: JSON.stringify(agreement.terms),
      contract_doc_markdown: agreement.markdown,
      // 模块3 自适应付款截止：结合约定开始时间收紧急单窗口（见 payment-deadline）
      payment_deadline: computePaymentDeadlineIso({
        nowMs: Date.now(),
        startsAtMs: startsAtMs != null && Number.isFinite(startsAtMs) ? startsAtMs : null,
        configHours: deadlineHours,
      }),
    })
    .select("id")
    .single();
  if (contractErr || !contractRow) {
    throw contractErr ?? new Error("contract insert returned no row");
  }
  const contractId = (contractRow as { id: string }).id;
  try {
    // 批13 SLA 复活：接单即落阶段起始时刻（stage 1 = ACCEPTED），sla-enforcer 据此计时
    await svc.from("contracts").update({ service_stage: 1, stage_entered_at: new Date().toISOString() }).eq("id", contractId);
  } catch (stageErr) {
    console.warn("[create-from-demand] service_stage init failed (non-blocking):", stageErr);
  }

  // 模块5：验收窗口 SLA 落行（默认 48h，环境变量可调），交验时据此立自动放款死线
  const slaEnv = Number(process.env.MILESTONE_SLA_HOURS);
  const slaHours = Number.isFinite(slaEnv) && slaEnv > 0 ? slaEnv : 48;
  const { error: msErr } = await svc.from("milestone_schedules").insert(
    agreement.terms.stages.map((s, i) => ({
      contract_id: contractId,
      title: s.title,
      amount: s.amountYuan,
      step_number: i + 1,
      status: "PENDING",
      sla_hours: slaHours,
    })),
  );
  if (msErr) throw msErr;

  return { contractId, agreementSource: agreement.source };
}
