import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * 模块4 防刷诚意发布金与周免费额度（派生核算，不另建计数表）：
 * - 每周默认 3 次免费发单：本周已建且未成交托管（HELD 系终态之前）的单子占额；
 * - 第 4 单起须缴 ¥1 独立诚意金（demand_publish_deposits.paid）；
 * - 单子成功托管 HELD 时：缴过 ¥1 的原路退回并置 refunded；占过免费额度的单退出占用（派生自动回补）；
 * - 需求方主动取消 / 无人接单过期：¥1 置 forfeited 不退。
 */

export const WEEKLY_FREE_PUBLISH_LIMIT = 3;
export const PUBLISH_DEPOSIT_YUAN = 1;

const ESCROW_PAID_FUND_STATUSES = ["HELD", "SETTLED", "COMPLETED", "SATISFACTION_HELD"];

export function weekStartMs(nowMs: number): number {
  const d = new Date(nowMs);
  const day = (d.getUTCDay() + 6) % 7; // 周一起始
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - day * 86_400_000;
}

export interface PublishQuota {
  weekUsedFree: number;
  weekLimit: number;
  freeRemaining: number;
  depositRequired: boolean;
}

export async function computePublishQuota(
  svc: SupabaseClient,
  userId: string,
  nowMs: number = Date.now(),
  weekLimitOverride?: number,
): Promise<PublishQuota> {
  const since = new Date(weekStartMs(nowMs)).toISOString();
  const { data: demands } = await svc
    .from("demands")
    .select("id")
    .eq("demander_id", userId)
    .gte("created_at", since)
    .limit(200);
  const demandIds = ((demands ?? []) as Array<{ id: string }>).map((d) => d.id);
  let weekUsedFree = 0;
  if (demandIds.length > 0) {
    const [{ data: deps }, { data: contracts }] = await Promise.all([
      svc.from("demand_publish_deposits").select("demand_id").in("demand_id", demandIds),
      svc.from("contracts").select("demand_id, fund_status").in("demand_id", demandIds).in("fund_status", ESCROW_PAID_FUND_STATUSES),
    ]);
    const depositDemandIds = new Set(((deps ?? []) as Array<{ demand_id: string | null }>).map((x) => x.demand_id).filter(Boolean) as string[]);
    const heldDemandIds = new Set(((contracts ?? []) as Array<{ demand_id: string | null }>).map((x) => x.demand_id).filter(Boolean) as string[]);
    weekUsedFree = demandIds.filter((id) => !depositDemandIds.has(id) && !heldDemandIds.has(id)).length;
  }
  const weekLimit = typeof weekLimitOverride === "number" && weekLimitOverride > 0 ? weekLimitOverride : WEEKLY_FREE_PUBLISH_LIMIT;
  const freeRemaining = Math.max(0, weekLimit - weekUsedFree);
  return { weekUsedFree, weekLimit, freeRemaining, depositRequired: freeRemaining <= 0 };
}

/** 托管 HELD 时刻：诚意金原路退回（mock 通道生成退款流水号；真实通道 deposit 为独立小额单，本地以退款单号记账）。 */
export async function refundPublishDepositOnHeld(
  svc: SupabaseClient,
  demandId: string,
  customerId: string | null | undefined,
): Promise<boolean> {
  const { data: dep } = await svc
    .from("demand_publish_deposits")
    .select("id, status")
    .eq("demand_id", demandId)
    .eq("status", "paid")
    .maybeSingle();
  const row = dep as { id: string } | null;
  if (!row) return false;
  const refundRef = `mock_refund_${crypto.randomUUID()}`;
  const { data: updated } = await svc
    .from("demand_publish_deposits")
    .update({ status: "refunded", refund_ref: refundRef, updated_at: new Date().toISOString() })
    .eq("id", row.id)
    .eq("status", "paid")
    .select("id");
  if (!updated || (updated as unknown[]).length === 0) return false;
  if (customerId) {
    await svc
      .from("notifications")
      .insert({
        user_id: customerId,
        title: "¥1 诚意发布金已退回",
        content: "您的需求已成功托管成交，防刷诚意发布金 ¥1 已原路退回。",
        type: "payment",
      })
      .then(() => {}, () => {});
  }
  return true;
}

/** 需求过期/取消：诚意金没收（paid → forfeited）。 */
export async function markPublishDepositForfeited(svc: SupabaseClient, demandId: string): Promise<void> {
  await svc
    .from("demand_publish_deposits")
    .update({ status: "forfeited", updated_at: new Date().toISOString() })
    .eq("demand_id", demandId)
    .eq("status", "paid")
    .then(() => {}, () => {});
}

/** 发单时把已缴诚意金挂到新建需求上（demand_id 回填）。 */
export async function linkPublishDepositToDemand(
  svc: SupabaseClient,
  depositId: string,
  userId: string,
  demandId: string,
): Promise<boolean> {
  const { data } = await svc
    .from("demand_publish_deposits")
    .update({ demand_id: demandId, updated_at: new Date().toISOString() })
    .eq("id", depositId)
    .eq("user_id", userId)
    .eq("status", "paid")
    .is("demand_id", null)
    .select("id");
  return !!data && (data as unknown[]).length > 0;
}
