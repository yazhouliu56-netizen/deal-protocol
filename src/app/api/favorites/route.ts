import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";

/**
 * 批12 收藏信赖服务者：GET 列表（带服务者公开摘要）/ POST 收藏 / DELETE 取消收藏。
 * 数据面 favorite_providers（RLS 本人读写）；写入走 service 并做本人归属校验。
 */
export const GET = withAuth(async (_req, user) => {
  const svc = getServiceClient();
  const { data: rows } = await svc
    .from("favorite_providers")
    .select("id, provider_id, last_contract_id, note, created_at")
    .eq("user_id", user.id)
    .order("created_at", { ascending: false })
    .limit(100);
  const list = ((rows ?? []) as Array<Record<string, unknown>>);
  const providerIds = [...new Set(list.map((r) => String(r.provider_id)))];
  const byId = new Map<string, Record<string, unknown>>();
  if (providerIds.length > 0) {
    const { data: profs } = await svc
      .from("profiles")
      .select("id, name, credit_score, avatar_preset, verification_status")
      .in("id", providerIds);
    for (const p of ((profs ?? []) as Array<Record<string, unknown>>)) byId.set(String(p.id), p);
  }
  return NextResponse.json({
    favorites: list.map((r) => ({
      id: r.id,
      providerId: r.provider_id,
      lastContractId: r.last_contract_id ?? null,
      note: r.note ?? null,
      createdAt: r.created_at,
      provider: byId.get(String(r.provider_id)) ?? null,
    })),
  });
});

export const POST = withAuth(async (req, user) => {
  const body = (await req.json().catch(() => ({}))) as { providerId?: unknown; lastContractId?: unknown; note?: unknown };
  const providerId = typeof body.providerId === "string" ? body.providerId : "";
  if (!providerId) return NextResponse.json({ error: "缺少 providerId" }, { status: 400 });
  if (providerId === user.id) return NextResponse.json({ error: "不能收藏自己" }, { status: 400 });
  const svc = getServiceClient();
  const { data: target } = await svc.from("profiles").select("id").eq("id", providerId).maybeSingle();
  if (!target) return NextResponse.json({ error: "服务者不存在" }, { status: 404 });
  const { data, error } = await svc
    .from("favorite_providers")
    .upsert(
      {
        user_id: user.id,
        provider_id: providerId,
        last_contract_id: typeof body.lastContractId === "string" ? body.lastContractId : null,
        note: typeof body.note === "string" ? body.note.slice(0, 200) : null,
      },
      { onConflict: "user_id,provider_id" },
    )
    .select("id, provider_id, last_contract_id, note, created_at")
    .single();
  if (error) return NextResponse.json({ error: "收藏失败，请稍后重试" }, { status: 500 });
  return NextResponse.json({ favorite: data });
});

export const DELETE = withAuth(async (req, user) => {
  const url = new URL(req.url);
  const providerId = url.searchParams.get("providerId") ?? "";
  if (!providerId) return NextResponse.json({ error: "缺少 providerId" }, { status: 400 });
  const svc = getServiceClient();
  const { error } = await svc
    .from("favorite_providers")
    .delete()
    .eq("user_id", user.id)
    .eq("provider_id", providerId);
  if (error) return NextResponse.json({ error: "取消收藏失败" }, { status: 500 });
  return NextResponse.json({ ok: true });
});
