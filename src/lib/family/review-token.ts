import type { SupabaseClient } from "@supabase/supabase-js";

type Svc = SupabaseClient;

/**
 * 批19A 子女只读把关令牌（family_review_tokens）：
 * - 免登录页只读渲染脱敏摘要（类目/金额/阶段/约定时间/脱敏商圈），零 PII（无真名/电话/邮箱/精确门牌）；
 * - 结案（SETTLED/CANCELLED）即作废；令牌 7 天过期；家人可点「已协助核对」（confirmed_at 留痕，不代替本人付款授权）。
 */
export const FAMILY_REVIEW_TTL_MS = 7 * 86_400_000;

export interface FamilyReviewDto {
  valid: boolean;
  reason?: "not_found" | "expired" | "revoked" | "closed";
  contractId?: string;
  title?: string;
  category?: string;
  amountYuan?: number;
  startsAt?: string | null;
  publicArea?: string | null;
  providerVerified?: boolean;
  stages?: Array<{ title: string; amountYuan: number }>;
  confirmedAt?: string | null;
  fundStatus?: string | null;
}

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

export function buildFamilyReviewDto(
  tokenRow: { expires_at?: string | null; revoked_at?: string | null; confirmed_at?: string | null } | null,
  contract: Record<string, unknown> | null,
  nowMs: number = Date.now(),
): FamilyReviewDto {
  if (!tokenRow) return { valid: false, reason: "not_found" };
  if (tokenRow.revoked_at) return { valid: false, reason: "revoked" };
  const exp = tokenRow.expires_at ? Date.parse(tokenRow.expires_at) : NaN;
  if (!Number.isFinite(exp) || exp <= nowMs) return { valid: false, reason: "expired" };
  if (!contract) return { valid: false, reason: "not_found" };
  const fundStatus = typeof contract.fund_status === "string" ? contract.fund_status : null;
  if (fundStatus === "SETTLED" || fundStatus === "CANCELLED") {
    return { valid: false, reason: "closed", contractId: String(contract.id ?? ""), fundStatus };
  }
  const terms = asRecord(contract.terms);
  const biz = asRecord(terms.bizParams);
  const stagesRaw = Array.isArray(terms.stages) ? terms.stages : [];
  return {
    valid: true,
    contractId: String(contract.id ?? ""),
    title: typeof terms.title === "string" && terms.title.trim() ? terms.title.trim() : "服务订单",
    category: typeof terms.category === "string" && terms.category.trim() ? terms.category.trim() : "生活服务",
    amountYuan: Number(contract.amount ?? terms.amountYuan ?? 0) || 0,
    startsAt: typeof terms.startsAt === "string" ? terms.startsAt : null,
    publicArea: typeof biz.area === "string" && biz.area.trim() ? biz.area.trim() : typeof biz.publicArea === "string" ? biz.publicArea.trim() : null,
    providerVerified: contract.provider_verified === true,
    stages: stagesRaw.map((s) => {
      const st = asRecord(s);
      return { title: typeof st.title === "string" ? st.title : "服务阶段", amountYuan: Number(st.amountYuan ?? 0) || 0 };
    }),
    confirmedAt: tokenRow.confirmed_at ?? null,
    fundStatus,
  };
}

export async function loadFamilyReview(svc: Svc, token: string, nowMs: number = Date.now()): Promise<FamilyReviewDto> {
  const clean = String(token ?? "").trim();
  if (!clean) return { valid: false, reason: "not_found" };
  const { data: tokenRow } = await svc
    .from("family_review_tokens")
    .select("token, contract_id, expires_at, revoked_at, confirmed_at")
    .eq("token", clean)
    .maybeSingle();
  const t = tokenRow as { contract_id?: string; expires_at?: string | null; revoked_at?: string | null; confirmed_at?: string | null } | null;
  if (!t?.contract_id) return { valid: false, reason: "not_found" };
  const { data: contract } = await svc
    .from("contracts")
    .select("id, amount, fund_status, terms, provider_id")
    .eq("id", t.contract_id)
    .maybeSingle();
  const c = (contract as Record<string, unknown> | null) ?? null;
  // 实名状态只出布尔（不下发姓名/证件任何字段）
  let providerVerified = false;
  if (c) {
    const pid = typeof c.provider_id === "string" ? c.provider_id : null;
    if (pid) {
      const { data: prof } = await svc.from("profiles").select("verification_status").eq("id", pid).maybeSingle();
      providerVerified = (prof as { verification_status?: string } | null)?.verification_status === "approved";
    }
    c.provider_verified = providerVerified;
  }
  return buildFamilyReviewDto(t, c, nowMs);
}

/** 家人协助核对留痕（免登录；重复点击幂等保留首次时刻）。 */
export async function confirmFamilyReview(svc: Svc, token: string, nowMs: number = Date.now()): Promise<{ ok: boolean; reason?: string }> {
  const dto = await loadFamilyReview(svc, token, nowMs);
  if (!dto.valid) return { ok: false, reason: dto.reason ?? "not_found" };
  if (!dto.confirmedAt) {
    await svc
      .from("family_review_tokens")
      .update({ confirmed_at: new Date(nowMs).toISOString() })
      .eq("token", String(token).trim())
      .is("confirmed_at", null);
  }
  return { ok: true };
}
