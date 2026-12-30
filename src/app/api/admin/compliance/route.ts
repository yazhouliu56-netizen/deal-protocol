import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { isAdminProfile } from "@/lib/role";
import { bustComplianceContextCache } from "@/lib/compliance/context";
import { assessWhitelistPattern } from "@/base/safe/content-compliance";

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
  const { data: whitelist } = await svc
    .from("compliance_whitelist")
    .select("id, pattern, scene, reason, source, enabled, ai_reviewed, created_at")
    .order("created_at", { ascending: false })
    .limit(100);
  return NextResponse.json({ logs: logs ?? [], profiles: profiles ?? [], whitelist: whitelist ?? [] });
});

/** 模块10 加白放行：管理员（或采纳 AI 二审建议）写入豁免条目，判定端白名单优先。 */
export const POST = withAuth(async (req: Request, user) => {
  const svc = getServiceClient();
  if (!(await requireAdmin(svc, user.id))) {
    return NextResponse.json({ error: "仅管理员可访问" }, { status: 403 });
  }
  const body = (await req.json().catch(() => ({}))) as {
    pattern?: unknown; scene?: unknown; reason?: unknown; source?: unknown; aiReviewed?: unknown;
  };
  const pattern = typeof body.pattern === "string" ? body.pattern.trim().slice(0, 120) : "";
  if (!pattern) return NextResponse.json({ error: "白名单词条不能为空" }, { status: 400 });
  // 全站重整第 4A 批红线：拒绝过短通配/泛类目/含硬拦截根词的危险 pattern（判定端同源口径）。
  const danger = assessWhitelistPattern(pattern);
  if (danger.dangerous) {
    return NextResponse.json(
      { error: danger.reason, code: "DANGEROUS_WHITELIST_PATTERN" },
      { status: 400 },
    );
  }
  const { data, error } = await svc
    .from("compliance_whitelist")
    .insert({
      pattern,
      scene: typeof body.scene === "string" ? body.scene.trim().slice(0, 60) : "",
      reason: typeof body.reason === "string" ? body.reason.trim().slice(0, 200) : "",
      source: typeof body.source === "string" ? body.source.slice(0, 30) : "admin",
      ai_reviewed: body.aiReviewed === true,
      enabled: true,
      created_by: user.id,
    })
    .select("id, pattern, scene, reason, source, enabled, ai_reviewed, created_at")
    .single();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  bustComplianceContextCache();
  return NextResponse.json({ entry: data }, { status: 201 });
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
  bustComplianceContextCache();
  return NextResponse.json({ profile: data });
});
