import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * 13A 争议统一读模型：`disputes`（合同域，唯一主源）+ `order_disputes`（遗留只读兼容合并）。
 * 归一化输出形状供用户列表/详情/管理列表共用；新合同争议绝不隐身（主查 disputes）。
 */
export interface UnifiedDispute {
  id: string;
  source: "contract" | "legacy";
  contractId: string | null;
  demandId: string | null;
  title: string | null;
  reason: string;
  status: string;
  channel: string | null;
  initiatorId: string | null;
  customerId: string | null;
  providerId: string | null;
  evidence: unknown;
  responderEvidence: unknown;
  proposal: {
    ratio: number | null;
    amount: number | null;
    reason: string | null;
    by: string | null;
    status: string | null;
    expiresAt: string | null;
  } | null;
  aiSuggestion: { ratio: number | null; rationale: string | null } | null;
  proposalCap?: number | null;
  resolution: string | null;
  createdAt: string;
  updatedAt: string;
}

type Row = Record<string, unknown>;

function str(v: unknown): string | null {
  return typeof v === "string" && v ? v : null;
}
function num(v: unknown): number | null {
  const n = Number(v);
  return Number.isFinite(n) && v != null ? n : null;
}

export function shapeContractDispute(r: Row, title: string | null, customerId: string | null, providerId: string | null, demandId: string | null): UnifiedDispute {
  const hasProposal = r.proposal_status != null || r.proposal_ratio != null;
  return {
    id: String(r.id),
    source: "contract",
    contractId: str(r.contract_id),
    demandId,
    title,
    reason: String(r.reason ?? "履约争议"),
    status: String(r.status ?? "OPEN"),
    channel: str(r.channel),
    initiatorId: str(r.initiator_id),
    customerId,
    providerId,
    evidence: r.evidence ?? null,
    responderEvidence: r.responder_evidence ?? null,
    proposal: hasProposal
      ? {
          ratio: num(r.proposal_ratio),
          amount: num(r.proposal_amount),
          reason: str(r.proposal_reason),
          by: str(r.proposal_by),
          status: str(r.proposal_status),
          expiresAt: str(r.proposal_expires_at),
        }
      : null,
    aiSuggestion:
      r.ai_suggested_ratio != null || r.ai_rationale != null
        ? { ratio: num(r.ai_suggested_ratio), rationale: str(r.ai_rationale) }
        : null,
    resolution: str(r.resolution),
    createdAt: String(r.created_at ?? ""),
    updatedAt: String(r.updated_at ?? r.created_at ?? ""),
  };
}

export function shapeLegacyDispute(r: Row, title: string | null): UnifiedDispute {
  return {
    id: String(r.id),
    source: "legacy",
    contractId: null,
    demandId: str(r.order_id),
    title,
    reason: String(r.reason ?? "履约争议"),
    status: String(r.status ?? "pending"),
    channel: null,
    initiatorId: str(r.initiator_id),
    customerId: null,
    providerId: null,
    evidence: r.evidence ?? r.evidence_urls ?? null,
    responderEvidence: null,
    proposal: null,
    aiSuggestion: null,
    resolution: null,
    createdAt: String(r.created_at ?? ""),
    updatedAt: String(r.updated_at ?? r.created_at ?? ""),
  };
}

/** 标题映射：contractId → demands.title（经 contracts.demand_id）。 */
export async function titleMapsForContracts(
  svc: SupabaseClient,
  contractIds: string[],
): Promise<Map<string, { title: string | null; demandId: string | null; customerId: string | null; providerId: string | null }>> {
  const map = new Map<string, { title: string | null; demandId: string | null; customerId: string | null; providerId: string | null }>();
  if (contractIds.length === 0) return map;
  const { data: cs } = await svc
    .from("contracts")
    .select("id, demand_id, customer_id, provider_id")
    .in("id", contractIds);
  const rows = (cs ?? []) as Array<{ id: string; demand_id: string | null; customer_id: string | null; provider_id: string | null }>;
  const demandIds = rows.map((c) => c.demand_id).filter(Boolean) as string[];
  const titleByDemand = new Map<string, string>();
  if (demandIds.length > 0) {
    const { data: ds } = await svc.from("demands").select("id, title").in("id", demandIds);
    for (const d of (ds ?? []) as Array<{ id: string; title: string }>) titleByDemand.set(d.id, d.title);
  }
  for (const c of rows) {
    map.set(c.id, {
      title: c.demand_id ? (titleByDemand.get(c.demand_id) ?? null) : null,
      demandId: c.demand_id ?? null,
      customerId: c.customer_id ?? null,
      providerId: c.provider_id ?? null,
    });
  }
  return map;
}

/** 用户侧统一列表：合同争议（我是当事方）+ 遗留争议（我是发起方）合并，按创建时间倒序。 */
export async function listDisputesForUser(svc: SupabaseClient, userId: string): Promise<UnifiedDispute[]> {
  const { data: partyContracts } = await svc
    .from("contracts")
    .select("id")
    .or(`customer_id.eq.${userId},provider_id.eq.${userId}`);
  const partyIds = ((partyContracts ?? []) as Array<{ id: string }>).map((c) => c.id);

  const [newRes, legacyRes] = await Promise.all([
    partyIds.length > 0
      ? svc.from("disputes").select("*").in("contract_id", partyIds).order("created_at", { ascending: false })
      : Promise.resolve({ data: [] as Row[] }),
    svc.from("order_disputes").select("*").eq("initiator_id", userId).order("created_at", { ascending: false }),
  ]);

  const newRows = (newRes.data ?? []) as Row[];
  const titles = await titleMapsForContracts(
    svc,
    newRows.map((r) => String(r.contract_id)).filter(Boolean),
  );
  const unified = newRows.map((r) => {
    const meta = titles.get(String(r.contract_id));
    return shapeContractDispute(r, meta?.title ?? null, meta?.customerId ?? null, meta?.providerId ?? null, meta?.demandId ?? null);
  });

  const legacyRows = (legacyRes.data ?? []) as Row[];
  const legacyDemandIds = legacyRows.map((r) => String(r.order_id)).filter(Boolean);
  const legacyTitles = new Map<string, string>();
  if (legacyDemandIds.length > 0) {
    const { data: ds } = await svc.from("demands").select("id, title").in("id", legacyDemandIds);
    for (const d of (ds ?? []) as Array<{ id: string; title: string }>) legacyTitles.set(d.id, d.title);
  }
  for (const r of legacyRows) {
    unified.push(shapeLegacyDispute(r, legacyTitles.get(String(r.order_id)) ?? null));
  }

  unified.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  return unified;
}
