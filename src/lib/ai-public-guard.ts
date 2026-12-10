import { NextResponse } from "next/server";
import { checkRateLimit, rateLimitResponse } from "@/lib/rate-limit";

/**
 * Phase0 F-03 游客 AI 端点防护（对照 publish/interpret 先例）：
 * 按 IP 窗口限流，把单 IP 每分钟调用上限压到合理值，
 * 防止 LLM 账单被刷、提示词注入面与指标污染。登录业务端点走 withAuth，不经此件。
 */

export function aiClientIp(req: Request): string {
  const fwd = req.headers.get("x-forwarded-for");
  if (fwd) return fwd.split(",")[0].trim();
  return req.headers.get("x-real-ip")?.trim() || "unknown";
}

/** 命中限流返回 429 响应；未命中返回 null（继续执行业务）。 */
export function aiIpGuard(
  req: Request,
  name: string,
  maxRequestsPerMinute: number,
): NextResponse | null {
  const result = checkRateLimit(`ai:${name}:${aiClientIp(req)}`, {
    windowMs: 60_000,
    maxRequests: maxRequestsPerMinute,
  });
  return result.allowed ? null : rateLimitResponse(result.resetAt);
}

/** 非字符串归一为空串，字符串截断到上限（拼 prompt 前收口输入长度）。 */
export function clampStr(v: unknown, max: number): string {
  return typeof v === "string" ? v.slice(0, max) : "";
}
