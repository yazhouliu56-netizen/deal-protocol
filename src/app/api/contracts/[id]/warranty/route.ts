import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { checkRateLimitDb } from "@/lib/rate-limit";
import { checkContentCompliance, COMPLIANCE_MESSAGE } from "@/base/safe/content-compliance";
import { loadComplianceContext } from "@/lib/compliance/context";
import { logComplianceHit } from "@/lib/compliance/audit-log";
import {
  createWarrantyClaim,
  listClaimsForContract,
  type WarrantyContractLike,
} from "@/lib/warranty/service";
import { isAdminProfile } from "@/lib/role";

/**
 * 批17B 质保返修单（¥0 隔离单）：
 * - GET：合同当事双方（或管理员）列返修单（惰性过期检查在服务层）；
 * - POST：仅原需求方在质保窗内发起（原因过三级合规 + 至少1图 + 防刷三锁在服务层）。
 */

async function loadContract(svc: ReturnType<typeof getServiceClient>, contractId: string) {
  const { data } = await svc
    .from("contracts")
    .select("id, customer_id, provider_id, fund_status, settled_at, warranty_expires_at, terms, amount")
    .eq("id", contractId)
    .maybeSingle();
  return data as WarrantyContractLike | null;
}

export const GET = withAuth(async (_req, user, ...args) => {
  const contractId = (await (args[0] as { params: Promise<{ id: string }> }).params).id;
  const svc = getServiceClient();
  const c = await loadContract(svc, contractId);
  if (!c) return NextResponse.json({ error: "合同不存在" }, { status: 404 });
  const isParty = c.customer_id === user.id || c.provider_id === user.id;
  if (!isParty) {
    const { data: prof } = await svc.from("profiles").select("role, roles").eq("id", user.id).maybeSingle();
    if (!isAdminProfile(prof as { role?: string; roles?: unknown } | null)) {
      return NextResponse.json({ error: "仅合同当事双方可查看质保返修单" }, { status: 403 });
    }
  }
  const claims = await listClaimsForContract(svc, contractId);
  return NextResponse.json({ claims });
});

export const POST = withAuth(async (req, user, ...args) => {
  const contractId = (await (args[0] as { params: Promise<{ id: string }> }).params).id;
  const rl = await checkRateLimitDb(`warranty-create:${user.id}`, { windowMs: 3600_000, maxRequests: 20 });
  if (!rl.allowed) return NextResponse.json({ error: "操作过于频繁，请稍后再试" }, { status: 429 });

  const body = (await req.json().catch(() => ({}))) as { reason?: unknown; photos?: unknown; photoUrls?: unknown };
  const reason = typeof body.reason === "string" ? body.reason.trim().slice(0, 500) : "";
  if (!reason) return NextResponse.json({ error: "请填写问题描述后再申请返修" }, { status: 400 });

  const comp = checkContentCompliance(reason, { ...(await loadComplianceContext()), category: "质保返修原因" });
  if (comp.tier !== "ok") {
    await logComplianceHit({ userId: user.id, source: "contracts.warranty", tier: comp.tier, reasons: comp.reasons, text: reason, categoryKey: "质保返修原因" });
  }
  if (comp.tier === "hard") {
    return NextResponse.json({ error: COMPLIANCE_MESSAGE, code: "COMPLIANCE_BLOCKED" }, { status: 400 });
  }

  const svc = getServiceClient();
  const c = await loadContract(svc, contractId);
  if (!c) return NextResponse.json({ error: "合同不存在" }, { status: 404 });

  const result = await createWarrantyClaim(svc, {
    contract: c,
    userId: user.id,
    reason,
    photoUrls: body.photoUrls ?? body.photos,
  });
  if (!result.ok) {
    return NextResponse.json({ error: result.message, code: result.code }, { status: result.status });
  }
  return NextResponse.json({ claim: result.data }, { status: 201 });
});
