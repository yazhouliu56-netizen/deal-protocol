import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { isAdminProfile } from "@/lib/role";
import { parseTraceRefParam, toPublicTrace } from "@/base/observability/trace-code";

/**
 * 按 REF 短码检索错误诊断记录（管理员，第 5 刀）：
 * GET ?ref=REF-XXXXXXXX → { ref, traces }；记录源为 metric_events(client_error_trace)，
 * 只回白名单标签映射的无 PII 诊断字段（route/kind/source/digest/时间）。
 */
async function requireAdmin(svc: ReturnType<typeof getServiceClient>, userId: string) {
  const { data: profile } = await svc.from("profiles").select("role, roles").eq("id", userId).maybeSingle();
  return isAdminProfile(profile as { role?: string; roles?: unknown } | null);
}

export const GET = withAuth(async (req: Request, user) => {
  const svc = getServiceClient();
  if (!(await requireAdmin(svc, user.id))) {
    return NextResponse.json({ error: "仅管理员可访问" }, { status: 403 });
  }
  const ref = parseTraceRefParam(new URL(req.url).searchParams.get("ref"));
  if (!ref) {
    return NextResponse.json({ error: "REF 短码不合法（格式 REF-XXXXXXXX）" }, { status: 400 });
  }
  const { data, error } = await svc
    .from("metric_events")
    .select("id, name, value, tags, created_at")
    .eq("name", "client_error_trace")
    .eq("tags->>ref", ref)
    .order("created_at", { ascending: false })
    .limit(20);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  const traces = ((data ?? []) as Array<{ id?: unknown; tags?: unknown; created_at?: unknown }>).map(toPublicTrace);
  return NextResponse.json({ ref, traces });
});
