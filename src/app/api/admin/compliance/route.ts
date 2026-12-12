import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { isAdminProfile } from "@/lib/role";

/**
 * 13A 合规审计与地区配置台 API（管理员）：
 * GET ?days=&tier=&source= → { logs, profiles }；PATCH { id, attirePolicy?, agePolicy?, hardBlockEnabled? } 调策略。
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
  const { searchParams } = new URL(req.url);
  const days = Math.min(90, Math.max(1, Number(searchParams.get("days") ?? 7) || 7));
  const tier = searchParams.get("tier");
  const source = searchParams.get("source");
  const since = new Date(Date.now() - days * 24 * 3600_000).toISOString();

  let q = svc
    .from("compliance_audit_logs")
    .select("id, user_id, source, tier, reasons, masked_excerpt, category_key, region_code, created_at")
    .gte("created_at", since)
    .order("created_at", { ascending: false })
    .limit(200);
  if (tier === "hard" || tier === "soft") q = q.eq("tier", tier);
  if (source) q = q.eq("source", source);
  const { data: logs, error } = await q;
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  const { data: profiles } = await svc.from("compliance_profiles").select("*").order("region_code");
  return NextResponse.json({ logs: logs ?? [], profiles: profiles ?? [] });
});

const POLICY_VALUES = new Set(["allow", "warn", "block"]);

export const PATCH = withAuth(async (req: Request, user) => {
  const svc = getServiceClient();
  if (!(await requireAdmin(svc, user.id))) {
    return NextResponse.json({ error: "仅管理员可访问" }, { status: 403 });
  }
  const body = (await req.json().catch(() => ({}))) as {
    id?: unknown; attirePolicy?: unknown; agePolicy?: unknown; hardBlockEnabled?: unknown;
  };
  const id = typeof body.id === "string" ? body.id : "";
  if (!id) return NextResponse.json({ error: "缺少策略档案 id" }, { status: 400 });

  const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (typeof body.attirePolicy === "string") {
    if (!POLICY_VALUES.has(body.attirePolicy)) return NextResponse.json({ error: "attirePolicy 非法" }, { status: 400 });
    patch.attire_policy = body.attirePolicy;
  }
  if (typeof body.agePolicy === "string") {
    if (!POLICY_VALUES.has(body.agePolicy)) return NextResponse.json({ error: "agePolicy 非法" }, { status: 400 });
    patch.age_policy = body.agePolicy;
  }
  if (typeof body.hardBlockEnabled === "boolean") patch.hard_block_enabled = body.hardBlockEnabled;
  if (Object.keys(patch).length === 1) {
    return NextResponse.json({ error: "无可更新字段" }, { status: 400 });
  }

  const { data, error } = await svc
    .from("compliance_profiles")
    .update(patch)
    .eq("id", id)
    .select("*")
    .single();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ profile: data });
});
