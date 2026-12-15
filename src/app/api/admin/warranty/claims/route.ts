import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { isAdminProfile } from "@/lib/role";

/** 批17B 管理员质保复核队列：默认 disputed_scope 在审单（可 ?status= 切换）。 */
export const GET = withAuth(async (req, user) => {
  const svc = getServiceClient();
  const { data: prof } = await svc.from("profiles").select("role, roles").eq("id", user.id).maybeSingle();
  if (!isAdminProfile(prof as { role?: string; roles?: unknown } | null)) {
    return NextResponse.json({ error: "仅管理员可访问" }, { status: 403 });
  }
  const status = new URL(req.url).searchParams.get("status") ?? "disputed_scope";
  const { data, error } = await svc
    .from("warranty_claims")
    .select("*")
    .eq("status", status)
    .order("created_at", { ascending: false })
    .limit(50);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ claims: data ?? [] });
});
