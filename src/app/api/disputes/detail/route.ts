import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { shapeContractDispute, shapeLegacyDispute, titleMapsForContracts } from "@/lib/dispute/unified";
import { proposalCapForReason } from "@/lib/dispute/proposal-settle";

/**
 * 13A 争议详情（统一）：优先 disputes 新表（按 id 或 contractId 查最新 OPEN/最近一条），
 * 查不到再回落 order_disputes 遗留行。当事方（合同双方）或发起方可读。
 */
export const GET = withAuth(async (request: Request, user) => {
  try {
    const supabase = getServiceClient();
    const { searchParams } = new URL(request.url);
    const id = searchParams.get("id");
    const contractId = searchParams.get("contractId");
    if (!id && !contractId) {
      return NextResponse.json({ error: "缺少维权记录 ID 或合同 ID" }, { status: 400 });
    }

    if (id || contractId) {
      let query = supabase.from("disputes").select("*");
      query = id ? query.eq("id", id) : query.eq("contract_id", contractId as string);
      const { data } = await query.order("created_at", { ascending: false }).limit(1);
      const row = ((data ?? []) as Array<Record<string, unknown>>)[0];
      if (row) {
        const titles = await titleMapsForContracts(supabase, [String(row.contract_id)]);
        const meta = titles.get(String(row.contract_id));
        const isParty =
          meta && (meta.customerId === user.id || meta.providerId === user.id);
        const isInitiator = String(row.initiator_id ?? "") === user.id;
        if (!isParty && !isInitiator) {
          return NextResponse.json({ error: "无权查看该争议" }, { status: 403 });
        }
        // 过期提议惰性失效（读时收敛，避免悬挂 pending 误导 UI）。
        let shaped = shapeContractDispute(row, meta?.title ?? null, meta?.customerId ?? null, meta?.providerId ?? null, meta?.demandId ?? null);
        shaped.proposalCap = proposalCapForReason(shaped.reason);
        if (
          shaped.proposal?.status === "pending" &&
          shaped.proposal.expiresAt &&
          Date.parse(shaped.proposal.expiresAt) < Date.now() &&
          shaped.status === "OPEN"
        ) {
          await supabase.from("disputes").update({ proposal_status: "expired" }).eq("id", shaped.id).eq("proposal_status", "pending");
          shaped = { ...shaped, proposal: { ...shaped.proposal, status: "expired" } };
        }
        return NextResponse.json(shaped);
      }
    }

    if (id) {
      const { data: legacy, error } = await supabase
        .from("order_disputes")
        .select("*")
        .eq("id", id)
        .single();
      if (error || !legacy) {
        return NextResponse.json({ error: "未找到维权记录" }, { status: 404 });
      }
      const lrow = legacy as Record<string, unknown>;
      if (String(lrow.initiator_id ?? "") !== user.id) {
        return NextResponse.json({ error: "无权查看非本人相关的维权记录" }, { status: 403 });
      }
      let title: string | null = null;
      if (lrow.order_id) {
        const { data: d } = await supabase.from("demands").select("title").eq("id", String(lrow.order_id)).maybeSingle();
        title = (d as { title?: string } | null)?.title ?? null;
      }
      return NextResponse.json(shapeLegacyDispute(lrow, title));
    }

    // 按 contractId 查询且无争议 → 200 空结果（合同页常态探测，避免控制台 404 噪声）。
    if (contractId && !id) {
      return NextResponse.json({ source: "none" });
    }
    return NextResponse.json({ error: "未找到维权记录" }, { status: 404 });
  } catch (err) {
    return NextResponse.json(
      { error: (err instanceof Error ? err.message : String(err)) || "查询维权详情失败" },
      { status: 500 },
    );
  }
});
