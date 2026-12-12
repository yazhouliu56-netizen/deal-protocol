import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { checkRateLimit, rateLimitResponse } from "@/lib/rate-limit";
import { suggestPrice, type PricingContext } from "@/base/pricing/suggest-price";
import {
  checkTextsCompliance,
  COMPLIANCE_MESSAGE,
} from "@/base/safe/content-compliance";

export const runtime = "nodejs";

/**
 * 11 批轻量报价重估协同（POST /api/pricing/estimate）：
 * withAuth + 限流；合规扫描全量文本，违规直接 400 且不返回任何估价；
 * 合法请求走与前端同一纯引擎（规则兜底恒定输出，前端防抖调用后以服务端结果为准）。
 */
const RULE_ESTIMATE = { windowMs: 60_000, maxRequests: 30 };

export const POST = withAuth(async (req: Request, user) => {
  const lim = checkRateLimit(`pricing-estimate:${user.id}`, RULE_ESTIMATE);
  if (!lim.allowed) return rateLimitResponse(lim.resetAt);

  const body = (await req.json().catch(() => ({}))) as {
    category?: unknown;
    guidedValues?: unknown;
    note?: unknown;
    extras?: unknown;
    durationMinutes?: unknown;
  };

  const guidedValues: Record<string, string> = {};
  if (body.guidedValues && typeof body.guidedValues === "object" && !Array.isArray(body.guidedValues)) {
    for (const [k, v] of Object.entries(body.guidedValues as Record<string, unknown>)) {
      if (typeof v === "string") guidedValues[k] = v.slice(0, 200);
    }
  }
  const extras = Array.isArray(body.extras)
    ? body.extras.filter((s): s is string => typeof s === "string").map((s) => s.slice(0, 200)).slice(0, 20)
    : [];
  const category = typeof body.category === "string" ? body.category.slice(0, 80) : "";
  const note = typeof body.note === "string" ? body.note.slice(0, 800) : "";

  const comp = checkTextsCompliance([category, note, ...Object.values(guidedValues), ...extras], { category });
  if (comp.tier !== "ok") {
    const { logComplianceHit } = await import("@/lib/compliance/audit-log");
    await logComplianceHit({
      userId: user.id,
      source: "pricing.estimate",
      tier: comp.tier,
      reasons: comp.reasons,
      text: [...extras, note].join(" "),
      categoryKey: category || null,
    });
  }
  if (comp.tier === "hard") {
    return NextResponse.json(
      { error: COMPLIANCE_MESSAGE, code: "COMPLIANCE_BLOCKED", tier: comp.tier, reasons: comp.reasons },
      { status: 400 },
    );
  }
  // 🟠 soft 场景偏好照常返回估价（偏好类条目在引擎内不加价），仅审计留痕。

  const ctx: PricingContext = {
    category,
    guidedValues,
    note,
    extras,
    durationMinutes:
      typeof body.durationMinutes === "number" && body.durationMinutes > 0
        ? Math.round(body.durationMinutes)
        : undefined,
  };
  return NextResponse.json({ suggestion: suggestPrice(ctx) });
});
