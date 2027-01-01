import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { resolveFamilyPayerAccess } from "@/lib/household/family-access";
import { computeEvidenceHash } from "@/base/safe/evidence-chain";

/**
 * 第2-1A刀双向到场健康初态互认（家属→服务方回执）：
 * - 买家或同家庭户主/payer_admin 确认「已知晓初态并安心」后幂等落 evidence_log：
 *   event_type=arrival_health_ack、order_id=null（避开 orders FK）、payload={contract_id,demand_id,ack_by,ack_role}；
 * - 同人重复确认直接回既有回执不重复落库；成功后 best-effort 轻量通知服务方。
 */
export const POST = withAuth(async (_req: Request, user, ...args: unknown[]) => {
  const { id: contractId } = await (args[0] as { params: Promise<{ id: string }> }).params;
  const svc = getServiceClient();

  const { data: contract } = await svc
    .from("contracts")
    .select("id, customer_id, provider_id, demand_id, account_group_id")
    .eq("id", contractId)
    .maybeSingle();
  const c = contract as {
    id: string; customer_id: string | null; provider_id: string | null;
    demand_id: string | null; account_group_id: string | null;
  } | null;
  if (!c) return NextResponse.json({ error: "合同不存在", code: "NOT_FOUND" }, { status: 404 });

  let ackRole: "customer" | "owner" | "payer_admin" | null = null;
  if (user.id === c.customer_id) {
    ackRole = "customer";
  } else {
    let groupId = c.account_group_id;
    if (!groupId && c.demand_id) {
      const { data: dRow } = await svc.from("demands").select("account_group_id").eq("id", c.demand_id).maybeSingle();
      groupId = (dRow as { account_group_id?: string | null } | null)?.account_group_id ?? null;
    }
    const access = await resolveFamilyPayerAccess(svc, { actorId: user.id, buyerId: c.customer_id, groupId });
    if (access.allowed) ackRole = access.role;
  }
  if (!ackRole) return NextResponse.json({ error: "仅买家或其家庭代付人可确认到场初态", code: "FORBIDDEN" }, { status: 403 });

  // 幂等：同人已确认则直接回既有回执。
  try {
    const { data: evRows } = await svc
      .from("evidence_log")
      .select("payload, created_at")
      .eq("event_type", "arrival_health_ack")
      .order("created_at", { ascending: false })
      .limit(20);
    const found = ((evRows ?? []) as Array<{ payload?: Record<string, unknown>; created_at?: string | null }>).find(
      (r) => r.payload?.contract_id === contractId && r.payload?.ack_by === user.id,
    );
    if (found?.payload) {
      return NextResponse.json({
        ok: true,
        already: true,
        ack: {
          ack_by: String(found.payload.ack_by ?? user.id),
          ack_role: String(found.payload.ack_role ?? ackRole),
          ack_at: found.created_at ?? null,
        },
      });
    }
  } catch {
    /* 幂等预查失败按新确认继续（落库仍受下方插入约束） */
  }

  const nowIso = new Date().toISOString();
  const payload = {
    contract_id: contractId,
    demand_id: c.demand_id,
    ack_by: user.id,
    ack_role: ackRole,
  };
  const hash = computeEvidenceHash(c.demand_id ?? contractId, "arrival_health_ack", payload, "GENESIS", nowIso);
  const { error } = await (svc.from("evidence_log") as unknown as {
    insert: (row: Record<string, unknown>) => Promise<{ error: { message: string } | null }>;
  }).insert({
    order_id: null,
    event_type: "arrival_health_ack",
    payload,
    payload_ref: null,
    captured_by: user.id,
    hash,
    prev_hash: "GENESIS",
  });
  if (error) return NextResponse.json({ error: "确认回执落库失败，请稍后再试", code: "ACK_WRITE_FAILED" }, { status: 500 });

  // best-effort 通知服务方（失败不回滚已落回执）。
  if (c.provider_id && c.provider_id !== user.id) {
    try {
      await svc.from("notifications").insert({
        user_id: c.provider_id,
        title: "家属已确认安心",
        content: "买家家属已查看到场健康初态并确认安心，可继续按约定服务。",
        type: "contract_update",
        link_url: `/workspace/contracts/${contractId}`,
        metadata: { contractId, demandId: c.demand_id, category: "order" },
      });
    } catch {
      /* 通知失败不阻断回执 */
    }
  }

  return NextResponse.json({
    ok: true,
    ack: { ack_by: user.id, ack_role: ackRole, ack_at: nowIso },
  });
});
