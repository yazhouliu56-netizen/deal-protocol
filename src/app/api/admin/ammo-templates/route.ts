import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { isAdminProfile } from "@/lib/role";

/**
 * 模块9 模板治理台列表（管理员）：库内全部 ammo_templates（含停用/已合并参照）。
 * 字段：身份 + 结构化配置（value_type/pricing_config/guide_questions/aliases/lifecycle）。
 */
export const GET = withAuth(async (_req: Request, user) => {
  const svc = getServiceClient();
  const { data: profile } = await svc.from("profiles").select("role, roles").eq("id", user.id).maybeSingle();
  if (!isAdminProfile(profile as { role?: string; roles?: unknown } | null)) {
    return NextResponse.json({ error: "仅管理员可访问" }, { status: 403 });
  }
  const { data, error } = await svc
    .from("ammo_templates")
    .select(
      "ammo_id, category, version, source, enabled, value_type, pricing_config, guide_questions, aliases, lifecycle_status, merged_into_ammo_id, updated_at, definition",
    )
    .order("lifecycle_status", { ascending: true })
    .order("category", { ascending: true })
    .limit(300);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ templates: data ?? [] });
});
