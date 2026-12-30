/**
 * 家庭代付资格判定（第 2 刀）：老人下单（合同 customer_id=长辈）、户主/代付管理员代理托管付款。
 * - 合同当事方 customer_id 归属不变；真实付款人只进审计（contract_events 元数据/证据链/通知），
 * - 金额仍强制取 contracts.amount（本模块不碰金额面，杜绝篡改）；
 * - 资格：同属一个家庭空间（合同 account_group_id）、代付人具 payer_admin（或家庭户主 owner）、
 *   下单长辈本人也是该家庭成员（或户主）；陌生人/已离组/普通成员（elder_member/co_manager）一律拒绝；
 * - 状态：主托管仅待托管（PENDING/PENDING_HELD）；增项补款（payableFundStatuses=["HELD"]）仅已托管合同的 accepted_unpaid 增项；协议非待对方确认/非作废。
 * 纯判定 evaluateProxyPay + 服务端解析 resolveProxyPayEligibility（IO 经注入 svc）。
 */
import type { SupabaseClient } from "@supabase/supabase-js";

type Svc = SupabaseClient;

export type ProxyPayReason =
  | "ELIGIBLE"
  | "SELF_PAY"
  | "NO_GROUP"
  | "NOT_PAYABLE"
  | "NEGOTIATION_PENDING"
  | "VOIDED"
  | "CUSTOMER_NOT_IN_GROUP"
  | "ACTOR_NOT_PAYER";

export interface ProxyPayInput {
  actorId: string;
  customerId: string | null;
  accountGroupId: string | null;
  /** 代付人在该家庭的角色（不在组内为 null）；owner 兜底见 actorIsOwner。 */
  actorRole: string | null;
  actorIsOwner: boolean;
  customerIsMember: boolean;
  customerIsOwner: boolean;
  fundStatus: string | null;
  negotiationStatus?: string | null;
  /** 可代付的合同资金状态白名单（缺省主托管 PENDING/PENDING_HELD；增项补款传 ["HELD"]）。 */
  payableFundStatuses?: string[];
}

export interface ProxyPayEvaluation {
  eligible: boolean;
  reason: ProxyPayReason;
  isProxy: boolean;
  groupId: string | null;
}

/** 纯判定（可单测）：顺序固定，先状态后身份，拒绝原因稳定。 */
export function evaluateProxyPay(input: ProxyPayInput): ProxyPayEvaluation {
  const groupId = input.accountGroupId?.trim() ? input.accountGroupId.trim() : null;
  const base = { isProxy: true, groupId };
  if (input.actorId && input.customerId && input.actorId === input.customerId) {
    return { ...base, eligible: false, reason: "SELF_PAY", isProxy: false };
  }
  if (!groupId || !input.customerId) return { ...base, eligible: false, reason: "NO_GROUP" };
  const fund = String(input.fundStatus ?? "").toUpperCase();
  const payable = (input.payableFundStatuses?.length ? input.payableFundStatuses : ["PENDING", "PENDING_HELD"])
    .map((s) => String(s).toUpperCase());
  if (!payable.includes(fund)) return { ...base, eligible: false, reason: "NOT_PAYABLE" };
  const neg = String(input.negotiationStatus ?? "").toUpperCase();
  if (neg === "PENDING_COUNTERPARTY_CONFIRM") return { ...base, eligible: false, reason: "NEGOTIATION_PENDING" };
  if (neg === "VOIDED") return { ...base, eligible: false, reason: "VOIDED" };
  if (!input.customerIsMember && !input.customerIsOwner) return { ...base, eligible: false, reason: "CUSTOMER_NOT_IN_GROUP" };
  const actorIsPayer = input.actorIsOwner || input.actorRole === "payer_admin";
  if (!actorIsPayer) return { ...base, eligible: false, reason: "ACTOR_NOT_PAYER" };
  return { ...base, eligible: true, reason: "ELIGIBLE" };
}

export interface ProxyPayResolveInput {
  actorId: string;
  customerId: string | null;
  accountGroupId: string | null;
  fundStatus: string | null;
  negotiationStatus?: string | null;
  payableFundStatuses?: string[];
}

/** 服务端解析：只读合同所示家庭的成员行 + 户主行，判定结果供支付链与横幅资格端点共用。 */
export async function resolveProxyPayEligibility(svc: Svc, input: ProxyPayResolveInput): Promise<ProxyPayEvaluation> {
  const groupId = input.accountGroupId?.trim() ? input.accountGroupId.trim() : null;
  if (!groupId || !input.customerId || input.actorId === input.customerId) {
    return evaluateProxyPay({
      actorId: input.actorId, customerId: input.customerId, accountGroupId: groupId,
      actorRole: null, actorIsOwner: false, customerIsMember: false, customerIsOwner: false,
      fundStatus: input.fundStatus, negotiationStatus: input.negotiationStatus,
      payableFundStatuses: input.payableFundStatuses,
    });
  }
  const [{ data: memberRows }, { data: groupRow }] = await Promise.all([
    svc.from("group_members").select("user_id, member_role").eq("group_id", groupId),
    svc.from("account_groups").select("owner_user_id").eq("id", groupId).maybeSingle(),
  ]);
  const members = (memberRows ?? []) as Array<{ user_id: string; member_role: string }>;
  const ownerId = (groupRow as { owner_user_id?: string | null } | null)?.owner_user_id ?? null;
  const actorRow = members.find((m) => m.user_id === input.actorId);
  return evaluateProxyPay({
    actorId: input.actorId,
    customerId: input.customerId,
    accountGroupId: groupId,
    actorRole: actorRow?.member_role ?? null,
    actorIsOwner: ownerId === input.actorId,
    customerIsMember: members.some((m) => m.user_id === input.customerId),
    customerIsOwner: ownerId === input.customerId,
    fundStatus: input.fundStatus,
    negotiationStatus: input.negotiationStatus,
    payableFundStatuses: input.payableFundStatuses,
  });
}

export interface ProxyPayAudit {
  paidBy: string;
  customerId: string;
  /** 代付所用家庭组（合同 account_group_id）。 */
  groupId: string;
  addendumId?: string;
}

/**
 * 回调侧反查：取该合同最近一笔代付授权审计（contract_events PAYMENT_PROXY_AUTHORIZED）。查不到回 null（按本人支付）。
 * 传 addendumId 时严格只认元数据带同一增项单的审计（增项付款与主托管审计分开，防串单误判代付）。
 */
export async function findProxyPayerForContract(svc: Svc, contractId: string, addendumId?: string): Promise<ProxyPayAudit | null> {
  try {
    const { data } = await svc
      .from("contract_events")
      .select("actor_id, metadata")
      .eq("contract_id", contractId)
      .eq("action", "PAYMENT_PROXY_AUTHORIZED")
      .order("created_at", { ascending: false })
      .limit(addendumId ? 20 : 1);
    const rows = (data ?? []) as Array<{ actor_id?: string; metadata?: string | null }>;
    const parse = (row: { metadata?: string | null }) => {
      try { return row.metadata ? (JSON.parse(row.metadata) as Record<string, unknown>) : {}; } catch { return {}; }
    };
    const row = addendumId
      ? rows.find((r) => r.actor_id && parse(r).addendumId === addendumId)
      : rows[0];
    if (!row?.actor_id) return null;
    const meta = parse(row);
    return {
      paidBy: typeof meta.paidBy === "string" && meta.paidBy ? meta.paidBy : row.actor_id,
      customerId: typeof meta.customerId === "string" ? meta.customerId : "",
      groupId: typeof meta.groupId === "string" ? meta.groupId : "",
      ...(typeof meta.addendumId === "string" && meta.addendumId ? { addendumId: meta.addendumId } : {}),
    };
  } catch {
    return null;
  }
}

/** 代付完成通知文案（给下单长辈；不含付款人证件/手机号等敏感面）。 */
export const PROXY_PAY_DONE_TITLE = "家人已代付完成";
export function proxyPayDoneContent(amountYuan?: number | null): string {
  const amt = typeof amountYuan === "number" && Number.isFinite(amountYuan) && amountYuan > 0 ? ` ¥${amountYuan}` : "";
  return `家人已帮您把这单的款${amt}付到平台暂存，服务方将按约定开始服务。`;
}
