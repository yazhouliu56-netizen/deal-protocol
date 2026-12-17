import type { SupabaseClient } from "@supabase/supabase-js";
import { round2, weekWindowStartIso } from "./topology";

type Svc = SupabaseClient;

export class TopologyError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, status: number, message: string) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

/** 搭子免费额度门：本周已免次 < 配额才免守约金；计数口径为近 7 天已托管搭子席位（自发单）。 */
export async function buddyFreeUsedThisWeek(svc: Svc, userId: string, nowMs: number = Date.now()): Promise<number> {
  const since = weekWindowStartIso(nowMs);
  const { data } = await svc
    .from("demands")
    .select("id")
    .eq("demander_id", userId)
    .eq("is_zero_commission_buddy", true)
    .gte("created_at", since)
    .limit(100);
  return (data ?? []).length;
}

/** 搭子双方到场签到：matched 后互点核验——双方席位到场即守约金全额原路退回 + 正向加分（best-effort 信用）。 */
export async function markBuddyArrival(svc: Svc, demandId: string, userId: string): Promise<{ bothArrived: boolean; refunded: boolean }> {
  const { data: seats } = await svc
    .from("contract_participants")
    .select("id, user_id, role, escrow_status, arrival_verified_at, deposit_amount_yuan")
    .eq("demand_id", demandId)
    .limit(10);
  const rows = (seats ?? []) as Array<{
    id: string; user_id: string; role: string; escrow_status: string; arrival_verified_at: string | null; deposit_amount_yuan: number;
  }>;
  const mine = rows.find((r) => r.user_id === userId);
  if (!mine) throw new TopologyError("NOT_PARTICIPANT", 403, "仅搭子参与者可签到");
  if (!mine.arrival_verified_at) {
    await svc.from("contract_participants").update({ arrival_verified_at: new Date().toISOString() }).eq("id", mine.id);
    mine.arrival_verified_at = new Date().toISOString();
  }
  const bothArrived = rows.length >= 2 && rows.every((r) => r.arrival_verified_at != null);
  if (!bothArrived) return { bothArrived: false, refunded: false };
  // CAS 抢占退款：仅 held→refunded 首个调用者写钱包流水，防并发双退。
  const claimable = rows.filter((r) => r.escrow_status === "held");
  const claimed: typeof rows = [];
  for (const seat of claimable) {
    const { data: flipped } = await svc
      .from("contract_participants")
      .update({ escrow_status: "refunded" })
      .eq("id", seat.id)
      .eq("escrow_status", "held")
      .select("id");
    if (flipped && (flipped as unknown[]).length > 0) claimed.push(seat);
  }
  if (claimed.length === 0) return { bothArrived: true, refunded: true };
  // 已 CAS 抢占的席位才走钱包退款（钱包入账 + buddy_deposit_refund 流水）
  for (const seat of claimed) {
    const dep = round2(Number(seat.deposit_amount_yuan ?? 0));
    if (dep > 0) {
      const { data: wallet } = await svc.from("provider_wallets").select("balance").eq("provider_id", seat.user_id).maybeSingle();
      const newBalance = Math.round((Number((wallet as { balance?: number } | null)?.balance ?? 0) + dep) * 100) / 100;
      if (wallet) {
        await svc.from("provider_wallets").update({ balance: newBalance }).eq("provider_id", seat.user_id);
      } else {
        await svc.from("provider_wallets").insert({ provider_id: seat.user_id, balance: dep });
      }
      await svc.from("wallet_logs").insert({
        provider_id: seat.user_id,
        amount: dep,
        type: "buddy_deposit_refund",
        order_id: seat.id,
        description: "互助搭子局碰面签到守约金全额退回",
      });
    }
    // 正向信用：到场守信 +1 分（仅已抢占行加，避免重复调用累加）
    try {
      const { data: prof } = await svc.from("profiles").select("credit_score").eq("id", seat.user_id).maybeSingle();
      const cur = Number((prof as { credit_score?: number } | null)?.credit_score ?? 50);
      await svc.from("profiles").update({ credit_score: Math.min(100, cur + 1) }).eq("id", seat.user_id);
    } catch {
      /* 加分失败不阻断退金 */
    }
  }
  return { bothArrived: true, refunded: true };
}
