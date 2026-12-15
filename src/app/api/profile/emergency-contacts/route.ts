import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { checkContentCompliance, COMPLIANCE_MESSAGE } from "@/base/safe/content-compliance";
import { loadComplianceContext } from "@/lib/compliance/context";

const MAX_CONTACTS = 3;
const PHONE_RE = /^1[3-9]\d{9}$/;

/**
 * 批15 紧急联系人 CRUD（本人）：SOS 亲友通知与行程分享的数据源。
 * 最多 3 位；严格 withAuth + 本人行校验；手机号仅本人可见（service 写、本人读）。
 */
export const GET = withAuth(async (_req, user) => {
  const svc = getServiceClient();
  const { data } = await svc
    .from("emergency_contacts")
    .select("id, name, phone, relation, auto_share, created_at")
    .eq("user_id", user.id)
    .order("created_at", { ascending: true })
    .limit(MAX_CONTACTS);
  return NextResponse.json({ contacts: data ?? [] });
});

export const POST = withAuth(async (req, user) => {
  const body = (await req.json().catch(() => ({}))) as {
    name?: unknown; phone?: unknown; relation?: unknown; autoShare?: unknown;
  };
  const name = typeof body.name === "string" ? body.name.trim().slice(0, 20) : "";
  const phone = typeof body.phone === "string" ? body.phone.trim() : "";
  const relation = typeof body.relation === "string" ? body.relation.trim().slice(0, 20) : null;
  const autoShare = body.autoShare === true;
  if (!name) return NextResponse.json({ error: "请填写联系人姓名" }, { status: 400 });
  if (!PHONE_RE.test(phone)) return NextResponse.json({ error: "手机号格式不正确（11 位）" }, { status: 400 });

  const comp = checkContentCompliance([name, relation ?? ""].join(" "), {
    ...(await loadComplianceContext()),
    category: "紧急联系人",
  });
  if (comp.tier === "hard") {
    return NextResponse.json({ error: COMPLIANCE_MESSAGE, code: "COMPLIANCE_BLOCKED" }, { status: 400 });
  }

  const svc = getServiceClient();
  const { count } = await svc
    .from("emergency_contacts")
    .select("id", { count: "exact", head: true })
    .eq("user_id", user.id);
  if ((count ?? 0) >= MAX_CONTACTS) {
    return NextResponse.json({ error: "紧急联系人最多 3 位，请先删除一位再添加" }, { status: 409 });
  }
  const { data, error } = await svc
    .from("emergency_contacts")
    .insert({ user_id: user.id, name, phone, relation, auto_share: autoShare })
    .select("id, name, phone, relation, auto_share, created_at")
    .single();
  if (error) return NextResponse.json({ error: "保存失败，请稍后重试" }, { status: 500 });
  return NextResponse.json({ contact: data }, { status: 201 });
});

export const DELETE = withAuth(async (req, user) => {
  const id = new URL(req.url).searchParams.get("id") ?? "";
  if (!id) return NextResponse.json({ error: "缺少 id" }, { status: 400 });
  const svc = getServiceClient();
  const { error } = await svc.from("emergency_contacts").delete().eq("id", id).eq("user_id", user.id);
  if (error) return NextResponse.json({ error: "删除失败" }, { status: 500 });
  return NextResponse.json({ ok: true });
});
