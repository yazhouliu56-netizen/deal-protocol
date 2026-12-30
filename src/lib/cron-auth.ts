import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";

/**
 * 定时任务统一鉴权（fail-closed）：
 * - CRON_SECRET 必须是非空字符串；未配置/空白/字面 "undefined"/"null" 一律视为未配置，
 *   返回 503（绝不与模板字符串 `Bearer ${undefined}` 比对放行）；
 * - Authorization 必须恰为 `Bearer <secret>`，常量时间比对；不匹配返回 401。
 */
export type CronAuthResult =
  | { authorized: true }
  | { authorized: false; status: 401 | 503; reason: "missing_secret" | "bad_token" };

const INVALID_SECRET_LITERALS = new Set(["undefined", "null"]);

export function checkCronAuth(
  authHeader: string | null,
  secret: string | null | undefined = process.env.CRON_SECRET,
): CronAuthResult {
  const normalized = typeof secret === "string" ? secret.trim() : "";
  if (!normalized || INVALID_SECRET_LITERALS.has(normalized.toLowerCase())) {
    return { authorized: false, status: 503, reason: "missing_secret" };
  }
  const PREFIX = "Bearer ";
  if (!authHeader || !authHeader.startsWith(PREFIX)) {
    return { authorized: false, status: 401, reason: "bad_token" };
  }
  const presented = authHeader.slice(PREFIX.length);
  const a = Buffer.from(presented, "utf8");
  const b = Buffer.from(normalized, "utf8");
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return { authorized: false, status: 401, reason: "bad_token" };
  }
  return { authorized: true };
}

/** 通过返回 null；拒绝返回可直接 return 的响应（503=未配置密钥，401=令牌不匹配）。 */
export function cronAuthGuard(req: { headers: { get(name: string): string | null } }): NextResponse | null {
  const result = checkCronAuth(req.headers.get("authorization"));
  if (result.authorized) return null;
  if (result.status === 503) {
    return NextResponse.json({ error: "CRON_SECRET not configured" }, { status: 503 });
  }
  return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
}
