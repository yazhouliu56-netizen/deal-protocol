import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { checkRateLimit, rateLimitResponse } from "@/lib/rate-limit";
import { timeoutRejection } from "@/lib/with-timeout";
import { suggestPrice, type PricingContext } from "@/base/pricing/suggest-price";
import {
  checkTextsCompliance,
  COMPLIANCE_MESSAGE,
} from "@/base/safe/content-compliance";
import { getServiceClient } from "@/lib/supabase-client";
import { findTemplateConfigByText, pricingConfigToBase } from "@/lib/ammo/template-config";
import { buildMarketHint, fetchMarketReferenceAuto } from "@/lib/pricing/market-calibration";
import { completeText } from "@/adapters/ai/gateway/engine";
import { loadComplianceContext } from "@/lib/compliance/context";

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
    cityTier?: unknown;
    isNight?: unknown;
    isWeekendOrHoliday?: unknown;
    distanceKm?: unknown;
    riskTier?: unknown;
    // 批19A 天气信号（暴雨/暴雪/台风/极寒高温标识或布尔；适配口，缺省无天气）
    weatherSeverity?: unknown;
    severeWeather?: unknown;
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

  const comp = checkTextsCompliance([category, note, ...Object.values(guidedValues), ...extras], { ...(await loadComplianceContext()), category });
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

  // 模块9 真实锚点注入：数据库模板基准 + 历史真实成交分位 + 模板风险档（失败一律回落静态词表）
  const svc = getServiceClient();
  const tpl = await findTemplateConfigByText(svc, category).catch(() => null);
  const templateBase = tpl ? pricingConfigToBase(tpl.pricingConfig, tpl.category) : null;
  const tplRiskTier = (tpl?.definition as { transferPolicy?: { riskTier?: string } } | null)?.transferPolicy?.riskTier;
  // 批21：样本不足时全自动合成城市行情（城市能级+常识时薪锚），零人工录表
  const cityTierText = typeof body.cityTier === "string" ? body.cityTier : undefined;
  const calibration = await fetchMarketReferenceAuto(svc, tpl?.category ?? category, { cityTier: cityTierText }).catch(() => null);

  const ctx: PricingContext = {
    category,
    guidedValues,
    note,
    extras,
    durationMinutes:
      typeof body.durationMinutes === "number" && body.durationMinutes > 0
        ? Math.round(body.durationMinutes)
        : undefined,
    cityTier: typeof body.cityTier === "string" ? body.cityTier.slice(0, 20) : undefined,
    isNight: body.isNight === true,
    isWeekendOrHoliday: body.isWeekendOrHoliday === true,
    distanceKm: typeof body.distanceKm === "number" && Number.isFinite(body.distanceKm) ? body.distanceKm : undefined,
    riskTier: typeof body.riskTier === "string" ? body.riskTier.slice(0, 10) : tplRiskTier,
    valueType: tpl?.valueType,
    templateBase,
    templateTiers: tpl?.pricingConfig.experientialTiers ?? null,
    marketCalibration: calibration,
    weatherSeverity:
      body.severeWeather === true
        ? true
        : typeof body.weatherSeverity === "string"
          ? body.weatherSeverity.slice(0, 40)
          : body.weatherSeverity === true,
  };
  let suggestion = suggestPrice(ctx);

  // 模块9 轻量 AI 精算（仅陌生行业/未知附加要求时触发）：短超时 + 地板钳制，失败纯规则兜底
  const hasUnknownExtras = suggestion.basis.some((b) => b.startsWith("额外交付要求"));
  // 仅无模板基准的陌生行业启用 AI 精算；有模板时库配置即权威（未知附加走规则计价，保确定性）
  if (!templateBase && (!tpl || hasUnknownExtras) && !suggestion.weatherLabel) {
    try {
      const promptCtx = [
        `类目：${category || "未识别"}`,
        note ? `备注：${note}` : "",
        Object.entries(guidedValues).map(([k, v]) => `${k}=${v}`).join("；"),
        extras.length ? `附加要求：${extras.join("；")}` : "",
        `规则引擎参考价：¥${suggestion.recommendedYuan}，平台地板价：¥${suggestion.floorYuan}`,
      ].filter(Boolean).join("\n");
      const raw = await Promise.race([
        completeText({
          task: "decompose",
          messages: [
            {
              role: "system",
              content:
                "你是本地生活服务行情估价助手。基于中国本地服务市场常识与给定规则参考价，对陌生行业或生僻附加要求给出合理成交参考价。只回 JSON：{\"recYuan\":数字,\"reason\":\"一句话计价理由\"}，不要解释过程。",
            },
            { role: "user", content: promptCtx },
          ],
          temperature: 0.2,
          maxTokens: 200,
          timeoutMs: 4000,
        }),
        timeoutRejection(4500, "AI_ESTIMATE_TIMEOUT"),
      ]) as { content?: string } | string;
      const text = typeof raw === "string" ? raw : (raw?.content ?? "");
      const m = text.match(/\{[\s\S]*\}/);
      if (m) {
        const parsed = JSON.parse(m[0]) as { recYuan?: unknown; reason?: unknown };
        const aiRec = Number(parsed.recYuan);
        const reason = typeof parsed.reason === "string" ? parsed.reason.trim().slice(0, 80) : "";
        if (Number.isFinite(aiRec) && aiRec >= suggestion.floorYuan && aiRec <= Math.max(suggestion.recommendedYuan * 2.5, suggestion.floorYuan * 3)) {
          const blended = Math.max(
            suggestion.floorYuan,
            Math.round(((suggestion.recommendedYuan + aiRec) / 2) / 5) * 5,
          );
          suggestion = {
            ...suggestion,
            recommendedYuan: blended,
            maxYuan: Math.max(suggestion.maxYuan, blended),
            basis: [...suggestion.basis, `AI 行情精算参考 ¥${Math.round(aiRec)}${reason ? `：${reason}` : ""}（已与规则价融合，不破地板价 ¥${suggestion.floorYuan}）`],
          };
        }
      }
    } catch {
      /* AI 精算失败/超时：纯规则结果照常（地板权威不依赖 AI） */
    }
  }
  // 批19A AI 动作留痕（best-effort，结构化指标不存原文）
  try {
    const { logAiAction } = await import("@/lib/ai/action-log");
    await logAiAction(svc, {
      actionType: "pricing_estimate",
      actorUserId: user.id,
      status: "ok",
      adopted: null,
      metadata: {
        hasTemplate: !!templateBase,
        marketSource: calibration?.source ?? null,
        weather: suggestion.weatherLabel ?? null,
        recommendedYuan: suggestion.recommendedYuan,
      },
    });
  } catch {
    /* 留痕失败不阻断估价 */
  }
  // 批21 草案卡透明避坑比价提示（一句话；样本/合成行情双路同口径）
  const marketHint = buildMarketHint(calibration, suggestion.recommendedYuan);
  if (marketHint && !suggestion.basis.some((b) => b.startsWith("同城行情"))) {
    suggestion = { ...suggestion, basis: [...suggestion.basis, marketHint] };
  }
  return NextResponse.json({ suggestion, marketHint });
});
