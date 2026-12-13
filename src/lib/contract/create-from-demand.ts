import { getServiceClient } from "@/lib/supabase-client";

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
}

export interface CreateContractOptions {
  amountYuanOverride?: number | null;
  negotiationStatus?: string;
  modifiedBy?: string | null;
  termsDiff?: unknown[] | null;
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

  const agreement = await generateSmartAgreement({
    demandTitle: String(demand.title ?? "服务订单"),
    description: String(demand.description ?? proto?.core_fields?.description ?? ""),
    category: proto?.category ?? (typeof catFields.category === "string" ? catFields.category : demand.title ?? null),
    bizParams: (catFields.bizParams as Record<string, unknown>) ?? null,
    startsAt: typeof catFields.startsAt === "string" ? catFields.startsAt : null,
    amountYuan: opts.amountYuanOverride ?? (Number(demand.price ?? catFields.budget ?? 0) || 0),
    stages: (Array.isArray(catFields.stages) ? catFields.stages : []) as Parameters<
      typeof generateSmartAgreement
    >[0]["stages"],
    ammoId: typeof catFields.ammoId === "string" ? catFields.ammoId : null,
    customerName: (custProf as { name?: string } | null)?.name ?? null,
    providerName: (provProf as { name?: string } | null)?.name ?? null,
  });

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
      negotiation_round: 0,
      ...(opts.modifiedBy ? { modified_by: opts.modifiedBy } : {}),
      ...(opts.termsDiff ? { terms_diff: opts.termsDiff } : {}),
      amount: agreement.terms.amountYuan,
      terms: JSON.stringify(agreement.terms),
      contract_doc_markdown: agreement.markdown,
      payment_deadline: new Date(Date.now() + deadlineHours * 3_600_000).toISOString(),
    })
    .select("id")
    .single();
  if (contractErr || !contractRow) {
    throw contractErr ?? new Error("contract insert returned no row");
  }
  const contractId = (contractRow as { id: string }).id;
  try {
    await svc.from("contracts").update({ service_stage: 1 }).eq("id", contractId);
  } catch (stageErr) {
    console.warn("[create-from-demand] service_stage init failed (non-blocking):", stageErr);
  }

  const { error: msErr } = await svc.from("milestone_schedules").insert(
    agreement.terms.stages.map((s, i) => ({
      contract_id: contractId,
      title: s.title,
      amount: s.amountYuan,
      step_number: i + 1,
      status: "PENDING",
    })),
  );
  if (msErr) throw msErr;

  return { contractId, agreementSource: agreement.source };
}
