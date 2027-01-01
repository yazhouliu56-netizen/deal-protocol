import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { resolveFamilyPayerAccess } from "@/lib/household/family-access";
import { loadPublicTrustProfile } from "@/lib/trust/public-profile";

/**
 * 第2-1A刀家属安心视图读口（零迁移、严格白名单）：
 * - 合同主行浏览器直查受 RLS 限制（仅当事双方），同家庭户主/payer_admin 经本口服务端放行；
 * - 仅回合同进度/金额状态、需求阶段、健康初态与最新确认回执、增项摘要与能力标记；
 * - 绝不回聊天消息、精确门牌、对方手机号/证件等私密面（terms 只摘健康子集，其余键整段丢弃）。
 */
export const GET = withAuth(async (_req: Request, user, ...args: unknown[]) => {
  const { id: contractId } = await (args[0] as { params: Promise<{ id: string }> }).params;
  const svc = getServiceClient();

  const { data: contract } = await svc
    .from("contracts")
    .select("id, customer_id, provider_id, demand_id, amount, fund_status, negotiation_status, paused_at, service_stage, account_group_id, terms")
    .eq("id", contractId)
    .maybeSingle();
  const c = contract as {
    id: string; customer_id: string | null; provider_id: string | null; demand_id: string | null;
    amount: number | null; fund_status: string | null; negotiation_status: string | null;
    paused_at: string | null; service_stage: number | null; account_group_id: string | null; terms: unknown;
  } | null;
  if (!c) return NextResponse.json({ error: "合同不存在", code: "NOT_FOUND" }, { status: 404 });

  let demandStatus: string | null = null;
  let demandGroupId: string | null = null;
  let demandArrivalCode: string | null = null;
  if (c.demand_id) {
    const { data: dRow } = await svc
      .from("demands")
      .select("id, status, account_group_id, arrival_code")
      .eq("id", c.demand_id)
      .maybeSingle();
    const d = dRow as { status?: string | null; account_group_id?: string | null; arrival_code?: string | null } | null;
    demandStatus = d?.status ?? null;
    demandGroupId = d?.account_group_id ?? null;
    demandArrivalCode = typeof d?.arrival_code === "string" && d.arrival_code ? d.arrival_code : null;
  }

  // 资格：原当事方 / 管理员 / 同家庭户主·代付人；其余 403。
  let viewerRole: "customer" | "provider" | "admin" | "owner" | "payer_admin" | null = null;
  if (user.id === c.customer_id) viewerRole = "customer";
  else if (user.id === c.provider_id) viewerRole = "provider";
  else {
    const { data: prof } = await svc.from("profiles").select("role").eq("id", user.id).maybeSingle();
    if ((prof as { role?: string } | null)?.role === "admin") {
      viewerRole = "admin";
    } else {
      const access = await resolveFamilyPayerAccess(svc, {
        actorId: user.id,
        buyerId: c.customer_id,
        groupId: c.account_group_id ?? demandGroupId,
      });
      if (access.allowed) viewerRole = access.role;
    }
  }
  if (!viewerRole) return NextResponse.json({ error: "无权查看该合同家属视图", code: "FORBIDDEN" }, { status: 403 });

  const isFamilyPayer = viewerRole === "owner" || viewerRole === "payer_admin";
  const canRespondAddendum = viewerRole === "customer" || isFamilyPayer;
  const cancellable = ["OPEN", "MATCHED", "BOOKED", "ASSIGNED", "DEPARTED", "ARRIVED"].includes(demandStatus ?? "");
  const canCancel = (viewerRole === "customer" || isFamilyPayer) && cancellable;

  // 健康初态：只摘四字段中的三项（不回现场照 URL 与任何附加键）。
  let eldercareArrivalHealth: { confirmed: boolean; confirmedAt: string | null; by: string | null } | null = null;
  try {
    const termsObj =
      typeof c.terms === "string"
        ? (JSON.parse(c.terms) as Record<string, unknown>)
        : ((c.terms ?? {}) as Record<string, unknown>);
    const h = termsObj.eldercareArrivalHealth as Record<string, unknown> | undefined;
    if (h && typeof h === "object") {
      eldercareArrivalHealth = {
        confirmed: h.confirmed === true,
        confirmedAt: typeof h.confirmedAt === "string" ? h.confirmedAt : null,
        by: typeof h.by === "string" ? h.by : null,
      };
    }
  } catch {
    eldercareArrivalHealth = null;
  }

  // 最新互认回执（evidence_log 事件锚，JS 侧按 payload.contract_id 过滤）。
  let arrivalHealthAck: { ack_by: string; ack_role: string; ack_at: string | null } | null = null;
  try {
    const { data: evRows } = await svc
      .from("evidence_log")
      .select("payload, created_at, captured_by")
      .eq("event_type", "arrival_health_ack")
      .order("created_at", { ascending: false })
      .limit(20);
    const found = ((evRows ?? []) as Array<{ payload?: Record<string, unknown>; created_at?: string | null }>).find(
      (r) => r.payload?.contract_id === contractId,
    );
    if (found?.payload) {
      arrivalHealthAck = {
        ack_by: String(found.payload.ack_by ?? ""),
        ack_role: String(found.payload.ack_role ?? ""),
        ack_at: found.created_at ?? null,
      };
    }
  } catch {
    arrivalHealthAck = null;
  }

  // 第2-1B刀：最新《今日安心简报》白名单子集（正文/隐患/时间/AI标记/计数，不含私密照片）。
  let safetyBriefing: {
    polishedText: string; summaryText: string; fallRisks: string[];
    createdAt: string | null; aiPolished: boolean; proofCount: number;
  } | null = null;
  try {
    const { data: bRows } = await svc
      .from("evidence_log")
      .select("payload, created_at")
      .eq("event_type", "safety_briefing")
      .order("created_at", { ascending: false })
      .limit(20);
    const found = ((bRows ?? []) as Array<{ payload?: Record<string, unknown>; created_at?: string | null }>).find(
      (r) => r.payload?.contract_id === contractId,
    );
    if (found?.payload) {
      const p = found.payload;
      safetyBriefing = {
        polishedText: typeof p.polished_text === "string" ? p.polished_text : "",
        summaryText: typeof p.summary_text === "string" ? p.summary_text : "",
        fallRisks: Array.isArray(p.fall_risks) ? p.fall_risks.filter((v): v is string => typeof v === "string") : [],
        createdAt: found.created_at ?? null,
        aiPolished: p.ai_polished === true,
        proofCount: Number(p.proof_count ?? 0) || 0,
      };
    }
  } catch {
    safetyBriefing = null;
  }

  // 第2-2B刀：行前确认时间 + 防伪工牌摘要（公开名片白名单零 PII：展示名/实名态/短单号/核销码）。
  let preVisitConfirmedAt: string | null = null;
  try {
    const { data: pvRows } = await svc
      .from("evidence_log")
      .select("payload, created_at")
      .eq("event_type", "pre_visit_confirm")
      .order("created_at", { ascending: false })
      .limit(20);
    const foundPv = ((pvRows ?? []) as Array<{ payload?: Record<string, unknown>; created_at?: string | null }>).find(
      (r) => r.payload?.contract_id === contractId,
    );
    if (foundPv) {
      preVisitConfirmedAt =
        (typeof foundPv.payload?.confirmed_at === "string" ? foundPv.payload.confirmed_at : null) ?? foundPv.created_at ?? null;
    }
  } catch {
    preVisitConfirmedAt = null;
  }
  let digitalIdSummary: { displayName: string; verified: boolean; verifiedLabel: string; contractShortCode: string; arrivalCode: string | null } | null = null;
  if (c.provider_id) {
    try {
      const dto = await loadPublicTrustProfile(svc, c.provider_id);
      if (dto) {
        digitalIdSummary = {
          displayName: dto.displayName,
          verified: dto.verified,
          verifiedLabel: dto.verifiedLabel,
          contractShortCode: contractId.slice(-6),
          arrivalCode: demandArrivalCode,
        };
      }
    } catch {
      digitalIdSummary = null;
    }
  }

  // 增项摘要（只回待确认/待付款两组最小面）。
  let pending: unknown[] = [];
  let acceptedUnpaid: unknown[] = [];
  try {
    const { data: aRows } = await svc
      .from("contract_addendums")
      .select("id, total_extra_yuan, status, created_at")
      .eq("contract_id", contractId)
      .order("created_at", { ascending: false });
    const mapped = ((aRows ?? []) as Array<Record<string, unknown>>).map((r) => ({
      id: String(r.id),
      totalExtraYuan: Number(r.total_extra_yuan ?? 0) || 0,
      status: String(r.status ?? ""),
      createdAt: (r.created_at as string | null) ?? null,
    }));
    pending = mapped.filter((r) => r.status === "pending");
    acceptedUnpaid = mapped.filter((r) => r.status === "accepted_unpaid");
  } catch {
    pending = [];
    acceptedUnpaid = [];
  }

  return NextResponse.json({
    ok: true,
    view: {
      contract: {
        id: c.id,
        amount: c.amount,
        fundStatus: c.fund_status,
        negotiationStatus: c.negotiation_status,
        pausedAt: c.paused_at,
        serviceStage: c.service_stage,
        demandId: c.demand_id,
      },
      demand: { id: c.demand_id, status: demandStatus },
      eldercareArrivalHealth,
      arrivalHealthAck,
      safetyBriefing,
      preVisitConfirmedAt,
      digitalIdSummary,
      addendums: { pending, acceptedUnpaid },
      canCancel,
      canRespondAddendum,
      viewerRole,
    },
  });
});
