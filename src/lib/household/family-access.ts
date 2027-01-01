/**
 * 同家庭代付/户主资格共用判定（第2-1A刀）：家属安心视图、健康互认、代取消共用同一口径。
 * - 锚点：下单买家（合同 customer_id / 需求 customer·demander）须确属该家庭（成员行或户主本人）；
 * - 放行：家庭户主 owner_user_id 或成员角色 payer_admin；普通成员与组外人员一律拒绝；
 * - 本函数只判「代付家属」身份，买家本人/合同当事方/管理员由各调用方先行放行。
 */
import type { SupabaseClient } from "@supabase/supabase-js";

type Svc = SupabaseClient;

export interface FamilyPayerAccess {
  allowed: boolean;
  role: "owner" | "payer_admin" | null;
  groupId: string | null;
  ownerId: string | null;
}

export async function resolveFamilyPayerAccess(
  svc: Svc,
  input: { actorId: string; buyerId: string | null; groupId: string | null | undefined },
): Promise<FamilyPayerAccess> {
  const groupId = input.groupId?.trim() ? input.groupId.trim() : null;
  const denied: FamilyPayerAccess = { allowed: false, role: null, groupId, ownerId: null };
  if (!groupId || !input.buyerId || input.actorId === input.buyerId) return denied;
  try {
    const [{ data: memberRows }, { data: groupRow }] = await Promise.all([
      svc.from("group_members").select("user_id, member_role").eq("group_id", groupId),
      svc.from("account_groups").select("owner_user_id").eq("id", groupId).maybeSingle(),
    ]);
    const members = (memberRows ?? []) as Array<{ user_id: string; member_role: string }>;
    const ownerId = (groupRow as { owner_user_id?: string | null } | null)?.owner_user_id ?? null;
    const buyerInGroup = ownerId === input.buyerId || members.some((m) => m.user_id === input.buyerId);
    if (!buyerInGroup) return { ...denied, ownerId };
    if (ownerId === input.actorId) return { allowed: true, role: "owner", groupId, ownerId };
    const actorRow = members.find((m) => m.user_id === input.actorId);
    if (actorRow?.member_role === "payer_admin") {
      return { allowed: true, role: "payer_admin", groupId, ownerId };
    }
    return { ...denied, ownerId };
  } catch {
    return denied;
  }
}
