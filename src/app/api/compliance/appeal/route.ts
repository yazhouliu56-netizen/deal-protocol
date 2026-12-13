import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { checkRateLimit, rateLimitResponse } from "@/lib/rate-limit";
import { logComplianceHit } from "@/lib/compliance/audit-log";

/**
 * 模块10 用户申诉入口：合规软提醒/硬拦截时用户可一键提交复核，
 * 落审计日志（source=user_appeal）供管理员在合规台标记误判/加白。
 */
export const POST = withAuth(async (req: Request, user) => {
  const lim = checkRateLimit(`compliance-appeal:${user.id}`, { windowMs: 60_000, maxRequests: 5 });
  if (!lim.allowed) return rateLimitResponse(lim.resetAt);
  const body = (await req.json().catch(() => ({}))) as { text?: unknown };
  const text = typeof body.text === "string" ? body.text.trim().slice(0, 500) : "";
  if (!text) return NextResponse.json({ error: "请填写被拦截的内容" }, { status: 400 });
  await logComplianceHit({
    userId: user.id,
    source: "user_appeal",
    tier: "soft",
    reasons: ["用户申诉复核"],
    text,
    categoryKey: "用户申诉",
  });
  return NextResponse.json({ ok: true, message: "已提交复核，管理员会在合规台处理" });
});
