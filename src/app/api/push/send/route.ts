import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import webpush from "web-push";
import { withAuth } from "@/lib/api-auth";

export const dynamic = "force-dynamic";

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL ?? process.env.SUPABASE_URL;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const vapidPub = process.env.VAPID_PUBLIC_KEY;
const vapidPriv = process.env.VAPID_PRIVATE_KEY;
const vapidSubject = process.env.VAPID_SUBJECT ?? "mailto:admin@oto.app";

function userIsAdmin(prof: { role?: string | null; roles?: string | null } | null): boolean {
  if (!prof) return false;
  const bag: string[] = [];
  if (prof.role) bag.push(String(prof.role));
  if (prof.roles) {
    try {
      const parsed = JSON.parse(String(prof.roles)) as unknown;
      if (Array.isArray(parsed)) bag.push(...parsed.map(String));
      else bag.push(String(parsed));
    } catch {
      bag.push(...String(prof.roles).split(",").map((s) => s.trim()));
    }
  }
  return bag.some((r) => r.toLowerCase() === "admin");
}

/**
 * PWA 真推（LAUNCH-GAP E 组）：POST /api/push/send（须登录；Phase0 F-02 加固）
 * body: { title, body?, tag?, icon?, badge?, url?, userId? }
 *  - 给他人发送或省略 userId 全广播 → 仅管理员；
 *  - 普通用户仅可给自己发送（userId === 会话 id）。
 * 返回逐订阅发送结果（web-push 端点失败自动清理无效订阅）。
 */
export const POST = withAuth(async (req: Request, user) => {
  if (!supabaseUrl || !serviceKey) {
    // 红线 5：无 Supabase 时沙盒模拟（方向 3）
    return NextResponse.json({ ok: true, mocked: true, reason: "supabase-not-configured", sent: 0, failed: 0, cleaned: 0, results: [] });
  }
  if (!vapidPub || !vapidPriv) {
    // 红线 5：无 VAPID 时沙盒模拟永不中断
    return NextResponse.json({ ok: true, mocked: true, reason: "vapid-not-configured", sent: 0, failed: 0, cleaned: 0, results: [] });
  }
  let body: {
    title?: string;
    body?: string;
    tag?: string;
    icon?: string;
    badge?: string;
    url?: string;
    userId?: string;
  } = {};
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: "bad-json" }, { status: 400 });
  }
  const payload = JSON.stringify({
    title: body.title ?? "OTO 空间协议",
    body: body.body ?? "",
    tag: body.tag ?? "oto-push",
    icon: body.icon ?? "/icon-192.png",
    badge: body.badge ?? "/icon-192.png",
    url: body.url ?? "/",
  });

  const supabase = createClient(supabaseUrl, serviceKey);

  // Phase0 F-02：发送权——全广播仅管理员；指定他人仅管理员；本人发送放行。
  let isAdmin = false;
  try {
    const { data: prof } = await supabase
      .from("profiles")
      .select("role, roles")
      .eq("id", user.id)
      .maybeSingle();
    isAdmin = userIsAdmin(prof as { role?: string | null; roles?: string | null } | null);
  } catch {
    isAdmin = false;
  }
  if (!body.userId && !isAdmin) {
    return NextResponse.json({ ok: false, error: "broadcast-admin-only" }, { status: 403 });
  }
  if (body.userId && body.userId !== user.id && !isAdmin) {
    return NextResponse.json({ ok: false, error: "forbidden-other-user" }, { status: 403 });
  }

  let query = supabase.from("push_subscriptions").select("endpoint, p256dh, auth");
  if (body.userId) {
    query = query.eq("user_id", body.userId);
  }
  const { data: subs, error } = await query;
  if (error) {
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  }
  if (!subs || subs.length === 0) {
    return NextResponse.json({ ok: false, error: "no-subscriptions" }, { status: 404 });
  }

  webpush.setVapidDetails(vapidSubject, vapidPub, vapidPriv);
  const results: { endpoint: string; ok: boolean; error?: string }[] = [];
  const dead: string[] = [];
  for (const s of subs) {
    try {
      await webpush.sendNotification(
        { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
        payload
      );
      results.push({ endpoint: s.endpoint.slice(0, 24) + "...", ok: true });
    } catch (e) {
      const err = e as { statusCode?: number; body?: string };
      results.push({
        endpoint: s.endpoint.slice(0, 24) + "...",
        ok: false,
        error: err.statusCode ? `HTTP ${err.statusCode}` : String(e),
      });
      // 410 Gone / 404 Not Found → 订阅失效，清理
      if (err.statusCode === 410 || err.statusCode === 404) {
        dead.push(s.endpoint);
      }
    }
  }
  if (dead.length > 0) {
    // 方向 3：优先经 SECURITY DEFINER RPC 清理（对齐 RLS 设计），失败回落直删
    for (const ep of dead) {
      const { error: rpcErr } = await supabase.rpc("delete_my_push_subscription", { p_endpoint: ep } as never);
      if (rpcErr) {
        await supabase.from("push_subscriptions").delete().eq("endpoint", ep);
      }
    }
  }
  return NextResponse.json({
    ok: true,
    sent: results.filter((r) => r.ok).length,
    failed: results.filter((r) => !r.ok).length,
    cleaned: dead.length,
    results,
  });
});
