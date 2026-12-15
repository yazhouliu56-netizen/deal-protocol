import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { maskPublicArea } from "@/lib/demand/public-area";
import { isAddressHidden } from "@/lib/safety/policy";
import { isBlockedEither } from "@/lib/safety/blocks";

/**
 * 批15 履约地址受控读口（替代合同页直查协议行）：
 * 当事方校验后按安全策略决定是否下发精确门牌——结案满 24h（无未决争议）或任一方拉黑后
 * 只回脱敏商圈 + 隐藏提示，精确门牌不再出境（阅后即焚语义）。
 */
export const GET = withAuth(async (_req, user, ...rest: unknown[]) => {
  const contractId = (await (rest[0] as { params: Promise<{ id: string }> }).params).id;
  const svc = getServiceClient();
  const { data: contract } = await svc
    .from("contracts")
    .select("id, customer_id, provider_id, fund_status, dispute_status, settled_at, updated_at, demand_id")
    .eq("id", contractId)
    .maybeSingle();
  const c = contract as {
    customer_id?: string; provider_id?: string; fund_status?: string | null;
    dispute_status?: string | null; settled_at?: string | null; updated_at?: string | null; demand_id?: string | null;
  } | null;
  if (!c) return NextResponse.json({ error: "合同不存在" }, { status: 404 });
  if (c.customer_id !== user.id && c.provider_id !== user.id) {
    return NextResponse.json({ error: "仅合同当事双方可查看履约地址" }, { status: 403 });
  }
  if (!c.demand_id) return NextResponse.json({ hidden: true, publicArea: null, exactAddress: null });

  const { data: dem } = await svc.from("demands").select("protocol_id").eq("id", c.demand_id).maybeSingle();
  const protoUuid = (dem as { protocol_id?: string | null } | null)?.protocol_id;
  if (!protoUuid) return NextResponse.json({ hidden: true, publicArea: null, exactAddress: null });
  const { data: proto } = await svc.from("protocols").select("category_fields").eq("id", protoUuid).maybeSingle();
  const bp = (((proto as { category_fields?: Record<string, unknown> } | null)?.category_fields?.bizParams ?? {}) as Record<string, unknown>);
  const exact = typeof bp.exactAddress === "string" && bp.exactAddress ? bp.exactAddress : null;
  const publicArea = maskPublicArea(
    typeof bp.publicArea === "string" && bp.publicArea ? bp.publicArea : (typeof bp.area === "string" ? bp.area : (exact ?? "")),
  );
  if (bp.onlineOnly === true) {
    return NextResponse.json({ hidden: true, onlineOnly: true, publicArea: null, exactAddress: null });
  }

  const otherId = c.customer_id === user.id ? c.provider_id : c.customer_id;
  const blockedEither = otherId ? await isBlockedEither(svc, user.id, String(otherId)) : false;
  const hidden = isAddressHidden({
    fundStatus: c.fund_status ?? null,
    settledAt: c.settled_at ?? c.updated_at ?? null,
    disputeStatus: c.dispute_status ?? null,
    blockedEither,
  });
  if (hidden) {
    return NextResponse.json({
      hidden: true,
      onlineOnly: false,
      publicArea: publicArea || null,
      exactAddress: null,
      notice: "出于隐私安全保护，精确门牌已自动隐藏",
    });
  }
  return NextResponse.json({ hidden: false, onlineOnly: false, publicArea: publicArea || null, exactAddress: exact });
});
