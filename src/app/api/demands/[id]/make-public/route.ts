import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";

/**
 * 批12 定向邀约转公开：仅发单人可操作（目标师傅久不响应时的一键出口）。
 * 清空 demands.target_provider_id 并同步 bizParams.targetProviderId，保护即刻解除。
 */
export const POST = withAuth(async (_req, user, ...args) => {
  const demandId = (await (args[0] as { params: Promise<{ id: string }> }).params).id;
  const svc = getServiceClient();
  const { data: demand } = await svc
    .from("demands")
    .select("id, demander_id, protocol_id, status")
    .eq("id", demandId)
    .maybeSingle();
  const d = demand as { demander_id?: string; protocol_id?: string | null; status?: string } | null;
  if (!d) return NextResponse.json({ error: "需求不存在" }, { status: 404 });
  if (d.demander_id !== user.id) return NextResponse.json({ error: "仅发单人可转为公开" }, { status: 403 });
  const status = String(d.status ?? "").toUpperCase();
  if (["CANCELLED", "SETTLED", "COMPLETED", "CLOSED"].includes(status)) {
    return NextResponse.json({ error: "该需求已终结，无法转为公开" }, { status: 409 });
  }
  const { error } = await svc.from("demands").update({ target_provider_id: null }).eq("id", demandId);
  if (error) return NextResponse.json({ error: "转为公开失败" }, { status: 500 });
  if (d.protocol_id) {
    const { data: proto } = await svc.from("protocols").select("category_fields").eq("id", d.protocol_id).maybeSingle();
    const cf = ((proto as { category_fields?: Record<string, unknown> } | null)?.category_fields ?? {}) as Record<string, unknown>;
    const biz = { ...((cf.bizParams ?? {}) as Record<string, unknown>) };
    biz.targetProviderId = null;
    delete biz.targetProviderId;
    await svc.from("protocols").update({ category_fields: { ...cf, bizParams: biz } }).eq("id", d.protocol_id).then(() => {}, () => {});
  }
  return NextResponse.json({ ok: true });
});
