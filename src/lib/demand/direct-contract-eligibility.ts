/**
 * 第2-2A刀 自带直签（4%）防历史套利：双方此前已有平台撮合/成交记录（普通大厅/AI 匹配
 * 的非直签需求或合同，任意方向）时，禁止再走 4% 自带直签通道，须走常规复约/定向单；
 * 此前仅有直签记录或零历史（外部真正新带入客户）则放行。纯读判定，IO 经注入 svc。
 */
import type { SupabaseClient } from "@supabase/supabase-js";

type Svc = SupabaseClient;

interface DemandPairRow {
  demander_id?: string | null;
  target_provider_id?: string | null;
  matched_provider_id?: string | null;
  is_direct_contract?: boolean | null;
}

interface ContractPairRow {
  customer_id?: string | null;
  provider_id?: string | null;
  is_direct_contract?: boolean | null;
}

function isPair(a: string | null | undefined, b: string | null | undefined, buyerId: string, providerId: string): boolean {
  return (
    (a === buyerId && b === providerId) ||
    (a === providerId && b === buyerId)
  );
}

/** 存在历史平台撮合/成交（非直签）即返回 true（应拦截直签创建）。查询异常按放行降级由调用方裁决。 */
export async function findDirectHistoryBlock(
  svc: Svc,
  input: { buyerId: string; providerId: string },
): Promise<boolean> {
  const { buyerId, providerId } = input;
  if (!buyerId || !providerId || buyerId === providerId) return false;
  try {
    const { data: demandRows } = await svc
      .from("demands")
      .select("demander_id, target_provider_id, matched_provider_id, is_direct_contract")
      .in("demander_id", [buyerId, providerId])
      .limit(50);
    const demandBlocked = ((demandRows ?? []) as DemandPairRow[]).some(
      (r) =>
        r.is_direct_contract !== true &&
        (isPair(r.demander_id, r.target_provider_id, buyerId, providerId) ||
          isPair(r.demander_id, r.matched_provider_id, buyerId, providerId)),
    );
    if (demandBlocked) return true;
  } catch {
    /* 需求表缺席按无记录继续查合同面 */
  }
  try {
    const { data: contractRows } = await svc
      .from("contracts")
      .select("customer_id, provider_id, is_direct_contract")
      .in("customer_id", [buyerId, providerId])
      .limit(50);
    return ((contractRows ?? []) as ContractPairRow[]).some(
      (r) => r.is_direct_contract !== true && isPair(r.customer_id, r.provider_id, buyerId, providerId),
    );
  } catch {
    return false;
  }
}
