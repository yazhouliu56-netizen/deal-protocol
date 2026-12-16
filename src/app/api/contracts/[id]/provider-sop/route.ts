import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { checkRateLimit, rateLimitResponse } from "@/lib/rate-limit";
import { getOrCreateProviderSop } from "@/lib/provider/sop-guide";

/**
 * 批19B AI 行前工具清单与 SOP：仅合同服务方在 HELD 后读取（生成一次缓存进 terms，后续零算力复用）。
 */
export const GET = withAuth(async (_req: Request, user, ...args: unknown[]) => {
  const lim = checkRateLimit(`provider-sop:${user.id}`, { windowMs: 60_000, maxRequests: 30 });
  if (!lim.allowed) return rateLimitResponse(lim.resetAt);
  const { id: contractId } = await (args[0] as { params: Promise<{ id: string }> }).params;
  const svc = getServiceClient();
  const { data: contract } = await svc.from("contracts").select("id, provider_id, fund_status").eq("id", contractId).maybeSingle();
  const c = contract as { id: string; provider_id?: string | null; fund_status?: string | null } | null;
  if (!c) return NextResponse.json({ error: "合同不存在" }, { status: 404 });
  if (c.provider_id !== user.id) return NextResponse.json({ error: "仅合同服务方可查看行前工具清单" }, { status: 403 });
  if (c.fund_status !== "HELD" && c.fund_status !== "SATISFACTION_HELD") {
    return NextResponse.json({ error: "托管生效后生成行前工具清单", code: "NOT_HELD" }, { status: 409 });
  }
  const result = await getOrCreateProviderSop(svc, contractId).catch(() => null);
  if (!result) return NextResponse.json({ error: "工具清单生成失败" }, { status: 500 });
  return NextResponse.json({ guide: result.guide, cached: result.cached });
});
