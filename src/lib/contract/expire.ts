/**
 * 合同惰性过期与作废释放（3B Task3 共享件）：
 * - expireContractIfOverdue：读/协商/确认/支付入口先调——超 payment_deadline
 *   且仍 PENDING_HELD 未锁定的合同作废，需求释放回 OPEN 大厅，双方通知。
 * - voidContractAndReleaseDemand：拒绝微调等路径共用同一作废+释放实现。
 * 全部经 service 客户端写（contracts/notifications 无对应写策略放行登录态直写）。
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { isPaymentOverdue } from "@/base/order/negotiation-diff";

export interface ExpirableContract {
  id: string;
  demand_id?: string | null;
  customer_id?: string | null;
  provider_id?: string | null;
  fund_status?: string | null;
  negotiation_status?: string | null;
  payment_deadline?: string | null;
}

async function notifyParties(
  svc: SupabaseClient,
  contract: ExpirableContract,
  title: string,
  content: string,
): Promise<void> {
  const rows = [contract.customer_id, contract.provider_id]
    .filter((v): v is string => !!v)
    .map((user_id) => ({ user_id, title, content, type: "contract_expired" }));
  if (rows.length === 0) return;
  try {
    await svc.from("notifications").insert(rows);
  } catch {
    /* 通知失败不阻断作废主流程 */
  }
}

/** 作废合同并把关联需求释放回 OPEN 大厅（matched 清空）。返回是否实际作废。 */
export async function voidContractAndReleaseDemand(
  svc: SupabaseClient,
  contract: ExpirableContract,
  reasonTitle: string,
  reasonContent: string,
): Promise<boolean> {
  const { data: updated } = await svc
    .from("contracts")
    .update({ fund_status: "CANCELLED", negotiation_status: "VOIDED" })
    .eq("id", contract.id)
    .eq("fund_status", "PENDING_HELD")
    .select("id");
  if (!updated || (updated as unknown[]).length === 0) return false;

  if (contract.demand_id) {
    await svc
      .from("demands")
      .update({ status: "OPEN", matched_provider_id: null, assigned_at: null })
      .eq("id", contract.demand_id)
      .in("status", ["ASSIGNED", "BOOKED"]);
  }
  await notifyParties(svc, contract, reasonTitle, reasonContent);
  // 模块3：作废同步进 IM 时间轴（失败不阻断作废结论）
  try {
    const { writeSystemEvent } = await import("@/lib/chat/system-event");
    await writeSystemEvent(contract.id, reasonContent.slice(0, 120), svc);
  } catch {
    /* 系统事件失败不阻塞作废 */
  }
  return true;
}

/** 惰性过期：逾期未付（仍 PENDING_HELD，含已 LOCKED 未托管）→ 作废+释放+通知。模块3 堵 LOCKED 永不过期悬挂。 */
export async function expireContractIfOverdue(
  svc: SupabaseClient,
  contract: ExpirableContract,
  nowMs: number = Date.now(),
): Promise<boolean> {
  if (contract.fund_status !== "PENDING_HELD") return false;
  if (!isPaymentOverdue(contract.payment_deadline, nowMs)) return false;
  return voidContractAndReleaseDemand(
    svc,
    contract,
    "合同已超时作废",
    "协议付款已超时未完成，合同自动作废，需求已释放回大厅等待重新接单。",
  );
}
