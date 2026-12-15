import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { createHash } from "node:crypto";
import { checkRateLimitDb } from "@/lib/rate-limit";

function hashIp(ip: string | undefined): string | null {
  if (!ip || typeof ip !== "string") return null;
  return createHash("sha256").update(ip).digest("hex").slice(0, 16);
}

// 批13：频控收编统一 DB 原子限流（rate_limit_buckets，多实例共享；无库回落进程内）；E2E 白名单直通不变
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX = 10;
function isE2EBypass(req: Request): boolean {
  if (process.env.E2E_BYPASS_RATELIMIT === "1") return true;
  try {
    return req.headers.get("x-e2e-bypass") === "1";
  } catch {
    return false;
  }
}
async function isRateLimited(userId: string, req: Request): Promise<boolean> {
  if (isE2EBypass(req)) return false;
  const r = await checkRateLimitDb(`roam-sync:${userId}`, { windowMs: RATE_LIMIT_WINDOW_MS, maxRequests: RATE_LIMIT_MAX });
  return !r.allowed;
}

export const GET = withAuth(async (_req, user) => {
  const supabase = getServiceClient();
  const { data, error } = await supabase
    .from("roam_devices")
    .select("*")
    .eq("user_id", user.id)
    .eq("is_active", true)
    .order("last_seen_at", { ascending: false });
  if (error) {
    return NextResponse.json({ devices: [], error: error.message }, { status: 200 });
  }
  return NextResponse.json({ devices: data ?? [] });
});

export const POST = withAuth(async (req, user) => {
  const supabase = getServiceClient();
  let body: { device_id?: string; fingerprint?: Record<string, unknown>; user_agent?: string; ip_hash?: string; ip?: string } = {};
  try {
    body = await req.json();
  } catch {
    body = {};
  }
  const device_id = typeof body.device_id === "string" ? body.device_id.trim() : "";
  if (!device_id) {
    return NextResponse.json({ error: "device_id required" }, { status: 400 });
  }
  const fingerprint = body.fingerprint && typeof body.fingerprint === "object" ? body.fingerprint : {};
  const user_agent = typeof body.user_agent === "string" ? body.user_agent.slice(0, 500) : null;
  const ipHashRaw = typeof body.ip_hash === "string" ? body.ip_hash : body.ip ? hashIp(body.ip) : null;
  const ip_hash = ipHashRaw ? String(ipHashRaw).slice(0, 64) : null;

  // 限流防刷：10 次/分钟，E2E 白名单直通（红线 5：429 亦返回已知设备与等级，不抛）
  if (await isRateLimited(user.id, req)) {
    const { data: curDevices } = await supabase
      .from("roam_devices")
      .select("device_id")
      .eq("user_id", user.id)
      .eq("is_active", true);
    const cnt = (curDevices ?? []).length;
    const lvl = cnt >= 3 ? "high" : cnt === 2 ? "watch" : "safe";
    const { data: all } = await supabase
      .from("roam_devices")
      .select("*")
      .eq("user_id", user.id)
      .eq("is_active", true)
      .order("last_seen_at", { ascending: false });
    return NextResponse.json(
      { ok: false, error: "Too Many Requests", risk: lvl, count: cnt, devices: all ?? [] },
      { status: 429 }
    );
  }

  // ON CONFLICT (user_id, device_id) 幂等 upsert
  const { error: upsertError } = await supabase.from("roam_devices").upsert(
    {
      user_id: user.id,
      device_id,
      fingerprint,
      user_agent,
      ip_hash,
      last_seen_at: new Date().toISOString(),
      is_active: true,
    },
    { onConflict: "user_id,device_id" }
  );
  if (upsertError) {
    return NextResponse.json({ error: upsertError.message }, { status: 500 });
  }

  // 拉全量计算风险（纯函数 riskOf）
  const { data: devices } = await supabase
    .from("roam_devices")
    .select("device_id")
    .eq("user_id", user.id)
    .eq("is_active", true);
  const bindings = (devices ?? []).map((d: { device_id: string }) => ({
    deviceId: d.device_id,
    identityId: user.id,
    firstSeen: 0,
    lastSeen: 0,
  }));
  // 简化：以 device_id 去重计数，同一 user 多 device 场景下 riskOf 需按 device 分组；
  // 此处取当前 device 的同 user 设备数作为 count 代理
  const count = bindings.length;
  const risk = count >= 3 ? "high" : count === 2 ? "watch" : "safe";

  if (risk === "high") {
    // 60s 审计去重：同 user+device 60s 内已记则跳过（SELECT 先查，竞态接受 1 条冗余）
    const since = new Date(Date.now() - 60_000).toISOString();
    const { data: recent } = await supabase
      .from("roam_risk_events")
      .select("id")
      .eq("user_id", user.id)
      .eq("device_id", device_id)
      .eq("event_type", "MULTI_DEVICE_LOGIN")
      .gt("created_at", since)
      .limit(1);
    if (!recent || recent.length === 0) {
      await supabase.from("roam_risk_events").insert({
        user_id: user.id,
        device_id,
        event_type: "MULTI_DEVICE_LOGIN",
        payload: { count, fingerprint, user_agent },
      });
    }
  }

  const { data: allDevices } = await supabase
    .from("roam_devices")
    .select("*")
    .eq("user_id", user.id)
    .eq("is_active", true)
    .order("last_seen_at", { ascending: false });

  return NextResponse.json({ ok: true, risk, count, devices: allDevices ?? [] });
});
