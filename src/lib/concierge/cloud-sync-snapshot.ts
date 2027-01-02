/**
 * 管家待办快照采集（仅服务端）：聚合待选报价候选与待托管合同，全部脱敏后供
 * 代谈排序与对话上下文摘要。证件仅查验已生效布尔，从不输出图片 URL 或明文。
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { listMyHouseholds } from "@/lib/household/service";
import { resolvePiiPlaintext } from "@/base/safe/pii-crypto";
import { ensurePiiKeyConfigured } from "@/lib/pii-key";
import { suggestPrice } from "@/base/pricing/suggest-price";
import { rankCandidates, type RankedCandidate } from "@/base/concierge/candidate-ranker";
import { extractDemandSoftSignals } from "@/base/matching/soft-profile";
import { maskEvidencePii } from "@/base/ai/evidence-normalize";
import { loadProviderSoftProfilesMap, type ProviderSoftProfileRow } from "@/lib/matching/soft-profile-service";

type Svc = SupabaseClient;

export interface WorkspaceRowLite {
  user_id: string;
  butler_name: string;
  prefer_fixed_provider: boolean;
  household_group_id: string | null;
  current_draft: unknown;
  guided_fields: unknown;
}

export async function loadWorkspaceRow(svc: Svc, userId: string): Promise<WorkspaceRowLite | null> {
  const { data } = await svc.from("concierge_workspaces").select("*").eq("user_id", userId).maybeSingle();
  return (data as WorkspaceRowLite | null) ?? null;
}

/** 报价留言二次清洗：掩码手机号/长数字串/邮箱 + 门牌号模式（楼/栋/单元/室）后截 200 字。 */
function scrubQuoteNote(text: string): string {
  return maskEvidencePii(text)
    .replace(/\d+\s*(号楼|栋|幢|单元|室|号)/g, "***")
    .replace(/第?[一二三四五六七八九十\d]+\s*(楼|单元|室)/g, "***")
    .slice(0, 200);
}

function maskedDisplayName(pf: Record<string, unknown> | undefined): string {
  if (!pf) return "OTO 用户";
  const nm = typeof pf.name === "string" ? pf.name.trim() : "";
  const approved = pf.verification_status === "approved";
  try {
    ensurePiiKeyConfigured();
    const plain = resolvePiiPlaintext(typeof pf.verification_real_name === "string" ? pf.verification_real_name : null);
    if (approved && plain && nm && nm === plain.trim()) return `${nm.slice(0, 1)}**`;
  } catch {
    /* 脱敏失败回落昵称原样（与报价列表同口径） */
  }
  return nm || "OTO 用户";
}

interface PendingContractLite {
  contractId: string;
  demandId: string | null;
  demandTitle: string;
  amountYuan: number;
  paymentDeadline: string | null;
  counterpartyName: string;
}

export interface PendingSnapshot {
  preferFixedProvider: boolean;
  bDemands: Array<{ demandId: string; title: string; ranked: RankedCandidate[]; quoteCount: number; waitHint: string | null }>;
  contracts: PendingContractLite[];
}

export async function collectPendingSnapshot(svc: Svc, userId: string): Promise<PendingSnapshot> {
  const ws = await loadWorkspaceRow(svc, userId).catch(() => null);
  const preferFixedProvider = ws?.prefer_fixed_provider !== false;

  const { data: demandRows } = await svc
    .from("demands")
    .select("id, title, description, price, protocol_id, status, created_at")
    .eq("demander_id", userId)
    .in("status", ["OPEN", "BOOKED"])
    .order("created_at", { ascending: false })
    .limit(20);
  const demands = (demandRows ?? []) as Array<Record<string, unknown>>;
  const demandIds = demands.map((d) => String(d.id));

  const { data: protoRows } = demandIds.length
    ? await svc.from("protocols").select("id, category, category_fields").in("id", demands.map((d) => String(d.protocol_id ?? "")).filter(Boolean))
    : { data: [] as unknown[] };
  const protoById = new Map<string, Record<string, unknown>>();
  for (const p of (protoRows ?? []) as Array<Record<string, unknown>>) protoById.set(String(p.id), p);

  const bDemandsRaw = demands.filter((d) => {
    const cf = (protoById.get(String(d.protocol_id ?? ""))?.category_fields ?? {}) as Record<string, unknown>;
    const bp = (cf.bizParams ?? {}) as Record<string, unknown>;
    return bp.quoteMode === "B";
  });

  const { data: quoteRows } = bDemandsRaw.length
    ? await svc
        .from("demand_quotes")
        .select("id, demand_id, provider_id, amount, message, created_at")
        .in("demand_id", bDemandsRaw.map((d) => String(d.id)))
        .eq("status", "pending")
        .order("created_at", { ascending: true })
    : { data: [] as unknown[] };
  const quotes = (quoteRows ?? []) as Array<Record<string, unknown>>;

  const providerIds = [...new Set(quotes.map((q) => String(q.provider_id)))];
  const profileById = new Map<string, Record<string, unknown>>();
  if (providerIds.length) {
    const { data: profs } = await svc
      .from("profiles")
      .select("id, name, credit_score, verification_status, avatar_preset, verified_gender, verification_real_name")
      .in("id", providerIds);
    for (const pf of (profs ?? []) as Array<Record<string, unknown>>) profileById.set(String(pf.id), pf);
  }

  const policeSet = new Set<string>();
  if (providerIds.length) {
    const { data: quals } = await svc
      .from("provider_qualifications")
      .select("user_id, verified, expires_at")
      .in("user_id", providerIds)
      .eq("qualification_type", "police_clearance")
      .eq("category", "general");
    const now = Date.now();
    for (const q of (quals ?? []) as Array<Record<string, unknown>>) {
      const exp = q.expires_at ? Date.parse(String(q.expires_at)) : NaN;
      if (q.verified === true && (Number.isNaN(exp) || exp > now)) policeSet.add(String(q.user_id));
    }
  }

  let fixedSet = new Set<string>();
  let taboosText = "";
  try {
    const mine = await listMyHouseholds(svc, userId);
    const groupIds = mine.map((h) => h.group.id);
    taboosText = String((mine[0]?.group.shared_assets as Record<string, unknown> | undefined)?.taboos ?? "");
    if (groupIds.length) {
      const { data: fixedRows } = await svc.from("household_fixed_providers").select("provider_id").in("group_id", groupIds);
      fixedSet = new Set(((fixedRows ?? []) as Array<Record<string, unknown>>).map((r) => String(r.provider_id)));
    }
  } catch {
    /* 家庭读取失败不阻断同步主链 */
  }

  const dealCountByProvider = new Map<string, number>();
  try {
    const { data: contractRows } = await svc.from("contracts").select("provider_id").eq("customer_id", userId).limit(200);
    for (const c of (contractRows ?? []) as Array<Record<string, unknown>>) {
      const pid = String(c.provider_id ?? "");
      if (pid) dealCountByProvider.set(pid, (dealCountByProvider.get(pid) ?? 0) + 1);
    }
  } catch {
    /* 合作次数查不到按 0 计 */
  }

  // 第2切片：批量读取报价者软画像（失败回空 Map 按中性计分，不阻断同步主链）
  const softMap = await loadProviderSoftProfilesMap(providerIds).catch(() => new Map<string, ProviderSoftProfileRow>());

  // 第2切片修复：同性别命中所需的期望性别 = 需求方本人性别（仅服务端排序因子，绝不下发前端/载荷）
  let demanderGender: "male" | "female" | null = null;
  try {
    const { data: meRow } = await svc.from("profiles").select("verified_gender").eq("id", userId).maybeSingle();
    const g = (meRow as { verified_gender?: unknown } | null)?.verified_gender;
    if (g === "male" || g === "female") demanderGender = g;
  } catch {
    demanderGender = null;
  }

  const bDemands: PendingSnapshot["bDemands"] = [];
  for (const d of bDemandsRaw) {
    const demandId = String(d.id);
    const dQuotes = quotes.filter((q) => String(q.demand_id) === demandId);
    if (!dQuotes.length) continue;
    const proto = protoById.get(String(d.protocol_id ?? ""));
    const cf = ((proto?.category_fields ?? {}) as Record<string, unknown>) ?? {};
    const corpus = `${String(d.title ?? "")} ${String(d.description ?? "")} ${taboosText}`;
    const sameGenderRequested = /(优先同性别|同性别优先|同性别服务者)/.test(corpus);
    const priceCap = typeof d.price === "number" && d.price > 0 ? d.price : null;
    const cfCap = typeof cf.budgetMax === "number" && cf.budgetMax > 0 ? cf.budgetMax : typeof cf.budget === "number" && cf.budget > 0 ? cf.budget : null;
    const budgetCapYuan = priceCap ?? cfCap ?? suggestPrice({ category: `${String(d.title ?? "")} ${String(d.description ?? "")}` }).maxYuan;
    const demandSoftSignals = extractDemandSoftSignals({
      title: d.title,
      description: d.description,
      homeRules: cf,
      householdTaboos: taboosText,
    });
    const createdMs = d.created_at ? Date.parse(String(d.created_at)) : NaN;
    const demandAgeMinutes = Number.isFinite(createdMs) ? Math.max(0, (Date.now() - createdMs) / 60000) : null;
    const inputs = dQuotes.map((q) => {
      const pid = String(q.provider_id);
      const pf = profileById.get(pid);
      const soft = softMap.get(pid);
      return {
        quoteId: String(q.id),
        providerId: pid,
        displayName: maskedDisplayName(pf),
        avatarPreset: typeof pf?.avatar_preset === "string" ? pf.avatar_preset : "mint",
        quoteAmount: Number(q.amount ?? 0),
        verified: pf?.verification_status === "approved",
        hasPoliceClearance: policeSet.has(pid),
        verifiedGender: (pf?.verified_gender === "male" || pf?.verified_gender === "female" ? pf.verified_gender : null) as "male" | "female" | null,
        creditScore: typeof pf?.credit_score === "number" ? pf.credit_score : 0,
        isFixedProvider: fixedSet.has(pid),
        householdServiceCount: dealCountByProvider.get(pid) ?? 0,
        note: typeof q.message === "string" && q.message.trim() ? scrubQuoteNote(q.message) : undefined,
        softTags: soft?.soft_tags?.slice(0, 3),
        traitScores: soft?.trait_scores,
        responseReliability: soft ? Number(soft.response_reliability) : null,
        aiSummary: soft?.ai_summary ? maskEvidencePii(soft.ai_summary).slice(0, 140) : null,
      };
    });
    const rankResult = rankCandidates(inputs, {
      budgetCapYuan,
      sameGenderRequested,
      preferredGender: sameGenderRequested ? demanderGender : null,
      preferFixedProvider,
      demandSoftSignals,
      demandAgeMinutes,
    });
    const ranked = rankResult.ranked;
    if (ranked.length) {
      bDemands.push({ demandId, title: String(d.title ?? "委托"), ranked, quoteCount: dQuotes.length, waitHint: rankResult.waitHint });
    }
  }

  const contracts: PendingContractLite[] = [];
  try {
    const { data: cRows } = await svc
      .from("contracts")
      .select("id, demand_id, provider_id, amount, payment_deadline")
      .eq("customer_id", userId)
      .eq("fund_status", "PENDING_HELD")
      .order("created_at", { ascending: false })
      .limit(10);
    const cList = (cRows ?? []) as Array<Record<string, unknown>>;
    if (cList.length) {
      const dIds = [...new Set(cList.map((c) => String(c.demand_id ?? "")).filter(Boolean))];
      const { data: dRows } = dIds.length ? await svc.from("demands").select("id, title").in("id", dIds) : { data: [] as unknown[] };
      const titleById = new Map<string, string>();
      for (const r of (dRows ?? []) as Array<Record<string, unknown>>) titleById.set(String(r.id), String(r.title ?? "委托"));
      const cpIds = [...new Set(cList.map((c) => String(c.provider_id ?? "")).filter(Boolean))];
      const missing = cpIds.filter((id) => !profileById.has(id));
      if (missing.length) {
        const { data: profs2 } = await svc
          .from("profiles")
          .select("id, name, credit_score, verification_status, avatar_preset, verified_gender, verification_real_name")
          .in("id", missing);
        for (const pf of (profs2 ?? []) as Array<Record<string, unknown>>) profileById.set(String(pf.id), pf);
      }
      for (const c of cList) {
        contracts.push({
          contractId: String(c.id),
          demandId: c.demand_id ? String(c.demand_id) : null,
          demandTitle: titleById.get(String(c.demand_id ?? "")) ?? "委托",
          amountYuan: Number(c.amount ?? 0),
          paymentDeadline: typeof c.payment_deadline === "string" ? c.payment_deadline : null,
          counterpartyName: maskedDisplayName(profileById.get(String(c.provider_id ?? ""))),
        });
      }
    }
  } catch {
    /* 待托管合同读取失败不阻断候选同步 */
  }

  return { preferFixedProvider, bDemands, contracts };
}

/** 对话上下文待办摘要（仅计数与自有标题，无对方身份/金额外泄面）。 */
export async function getPendingOrderSummary(userId: string, svc: Svc): Promise<string[]> {
  const snapshot = await collectPendingSnapshot(svc, userId).catch(() => null);
  if (!snapshot) return [];
  const lines: string[] = [];
  const quoteTotal = snapshot.bDemands.reduce((s, d) => s + d.quoteCount, 0);
  if (quoteTotal > 0) {
    const best = snapshot.bDemands[0];
    lines.push(`您有 ${quoteTotal} 份待选报价正在等您拍板${best ? `，最近一单是「${best.title}」` : ""}，小肥肥已在主线整理好候选对比卡。`);
  }
  if (snapshot.contracts.length > 0) {
    const latest = snapshot.contracts[0];
    lines.push(`您有 ${snapshot.contracts.length} 份合同等您托管付款${latest ? `，最近一份是「${latest.demandTitle}」` : ""}，点主线里的合同卡就能直达。`);
  }
  return lines;
}
