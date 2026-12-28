import { NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase-client";
import { checkRateLimit, rateLimitResponse } from "@/lib/rate-limit";
import {
  buildTraceTags,
  sanitizeClientErrorInput,
} from "@/base/observability/trace-code";

/**
 * 错误短码上报（第 5 刀）：错误边界生成的 REF 短码 + 无 PII 诊断标签经此落 metric_events。
 * - 匿名可调（游客报错页同样需要短码）：IP 限流（60s/20 次）+ 入参白名单剥离兜底；
 * - 入参经 sanitizeClientErrorInput 收口：只保留 ref/去参路由/digest/类名/来源，原文消息一律丢弃；
 * - 落库名 client_error_trace 已登记 METRIC_NAMES 代码白名单（免新迁移）。
 */
const RULE_CLIENT_ERROR = { windowMs: 60_000, maxRequests: 20 };

function clientIp(req: Request): string {
  const h = req.headers.get("x-forwarded-for");
  return h ? h.split(",")[0].trim().slice(0, 64) || "unknown" : "unknown";
}

export async function POST(req: Request) {
  const lim = checkRateLimit(`client-error:${clientIp(req)}`, RULE_CLIENT_ERROR);
  if (!lim.allowed) return rateLimitResponse(lim.resetAt);

  let body: unknown = null;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "参数不完整" }, { status: 400 });
  }
  const clean = sanitizeClientErrorInput(body);
  if (!clean) {
    return NextResponse.json({ error: "REF 短码不合法" }, { status: 400 });
  }

  try {
    const svc = getServiceClient();
    const { error } = await svc.from("metric_events").insert({
      name: "client_error_trace",
      value: 1,
      tags: buildTraceTags(clean),
    });
    if (error) {
      console.warn("[client-error] insert failed", error.message);
      return NextResponse.json({ ok: false }, { status: 500 });
    }
    return NextResponse.json({ ok: true, ref: clean.ref });
  } catch (e) {
    console.warn("[client-error] insert threw", e instanceof Error ? e.message : e);
    return NextResponse.json({ ok: false }, { status: 500 });
  }
}
