import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { assembleAmmo, registerDynamicAmmo, validateAmmoConfig } from "@/ammo/factory";
import { persistAmmoTemplate } from "@/ammo/template-store";
import { completeText } from "@/adapters/ai/gateway/engine";
import { getServiceClient } from "@/lib/supabase-client";
import { isAdminProfile } from "@/lib/role";
import type { IHolographicAmmoConfig } from "@/types/ammo-schema";

// 5/min 限流（单实例内存 LRU）
const RATE_LIMIT_MAX = 5;
const RATE_LIMIT_WINDOW_MS = 60_000;
const rateLimitMap = new Map<string, number[]>();
function isRateLimited(userId: string): boolean {
  const now = Date.now();
  const arr = rateLimitMap.get(userId) ?? [];
  const recent = arr.filter((t) => now - t < RATE_LIMIT_WINDOW_MS);
  if (recent.length >= RATE_LIMIT_MAX) {
    rateLimitMap.set(userId, recent);
    return true;
  }
  recent.push(now);
  rateLimitMap.set(userId, recent);
  return false;
}

const SYSTEM_PROMPT = `你是 O2O 弹药工厂的 8D 配置生成器。仅输出严格 JSON，禁止 Markdown 解释。
输出必须符合 IHolographicAmmoConfig：
{
  "ammoId": "kebab-v1",
  "category": "任意中文品类如 上门洗车",
  "version": "1.0.0",
  "supplyCluster": "C1_MOBILITY|C2_IN_HOME|C3_TECH_B2B",
  "pricingModel": { "kind": "FIXED", "amountYuan": 50 } | { "kind": "PER_SEAT", "perSeatYuan": 80, "minSeats": 2 } | { "kind": "HOURLY", "hourlyYuan": 60 } | { "kind": "FORMULA", "formula": "..." },
  "fuzePolicy": { "kind": "IMPACT" | "DELAY" | "PROXIMITY" | "IMPACT_INHOME" },
  "forwardHooks": ["ArrivalCheckHook","CleaningCheckHook","OnsiteQuoteHook","AASplitSettleHook","PrivacyShieldHook","DepartureFinishHook"] 仅白名单 6 个
}
 few-shot pet-boarding-v1:
{"ammoId":"pet-boarding-v1","category":"宠物寄养","version":"1.0.0","supplyCluster":"C2_IN_HOME","pricingModel":{"kind":"FIXED","amountYuan":80},"fuzePolicy":{"kind":"IMPACT_INHOME"},"forwardHooks":[]}
仅输出 JSON 对象，无注释。`;

function extractJson(raw: string): string | null {
  const cleaned = raw.replace(/```(?:json)?/gi, "").trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  return cleaned.slice(start, end + 1);
}

function templateConfig(prompt: string, category?: string): IHolographicAmmoConfig {
  const cat = (category || prompt.slice(0, 12).trim() || "通用服务").slice(0, 20);
  const safeCat = cat.replace(/[^\u4e00-\u9fa5a-z0-9]+/gi, "-").replace(/^-|-$/g, "") || "generic";
  const ammoIdRaw = safeCat.toLowerCase().slice(0, 30);
  const ammoId = ammoIdRaw.includes("-v1") ? ammoIdRaw : `${ammoIdRaw}-v1`;
  return {
    ammoId,
    category: cat,
    version: "1.0.0",
    supplyCluster: "C1_MOBILITY",
    pricingModel: { kind: "FIXED", amountYuan: 50 } as unknown as IHolographicAmmoConfig["pricingModel"],
    fuzePolicy: { kind: "IMPACT" } as unknown as IHolographicAmmoConfig["fuzePolicy"],
    forwardHooks: [],
  } as unknown as IHolographicAmmoConfig;
}

export const POST = withAuth(async (req, user) => {
  // 唯一权威管理员守卫：模板生成/热注册/落库仅管理员可为，普通登录用户一律 403。
  const svc = getServiceClient();
  const { data: profile } = await svc.from("profiles").select("role, roles").eq("id", user.id).single();
  if (!isAdminProfile(profile)) {
    return NextResponse.json({ ok: false, error: "Forbidden" }, { status: 403 });
  }
  if (isRateLimited(user.id)) {
    return NextResponse.json({ ok: false, error: "Too Many Requests" }, { status: 429 });
  }
  let body: { prompt?: string; category?: string } = {};
  try {
    body = await req.json();
  } catch {
    body = {};
  }
  const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
  const category = typeof body.category === "string" ? body.category.trim() : undefined;
  if (!prompt) return NextResponse.json({ ok: false, error: "prompt required" }, { status: 400 });

  let rawJson: string | null = null;
  // 3A Task2 收口：走统一网关 chat 链（N 模型排队 + 熔断轮询），不再直连 DeepSeek。
  // 无可用 provider / 失败 → 模板降级（红线 5 永不 500）。
  try {
    const outcome = await completeText({
      task: "chat",
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: `prompt: ${prompt}\ncategory: ${category ?? ""}` },
      ],
      temperature: 0.2,
      maxTokens: 2048,
      timeoutMs: 30_000,
    });
    if (outcome.ok) rawJson = extractJson(outcome.content);
  } catch {
    rawJson = null;
  }

  let config: IHolographicAmmoConfig;
  if (rawJson) {
    try {
      const parsed = JSON.parse(rawJson) as IHolographicAmmoConfig;
      // category 覆盖（显式传入优先）
      if (category) parsed.category = category;
      config = parsed;
    } catch {
      config = templateConfig(prompt, category);
    }
  } else {
    config = templateConfig(prompt, category);
  }

  const verdict = validateAmmoConfig(config);
  if (!verdict.ok) {
    return NextResponse.json({ ok: false, error: "validation failed", errors: verdict.errors }, { status: 422 });
  }
  const assembled = assembleAmmo(config);
  if (!assembled.ok) {
    return NextResponse.json({ ok: false, error: "assembly failed", errors: assembled.errors }, { status: 422 });
  }
  const reg = registerDynamicAmmo(config);
  if (!reg.ok) {
    return NextResponse.json({ ok: false, error: "register failed", errors: reg.errors }, { status: 422 });
  }
  // 3A Task3：注册成功即落库 ammo_templates（best-effort，persisted 透出）
  const persisted = await persistAmmoTemplate(config);
  return NextResponse.json({
    ok: true,
    ammoId: assembled.ammo.ammoId,
    category: assembled.ammo.category,
    holographic: assembled.ammo.holographic,
    persisted,
    // P4-T3：全量 config 随包下发，供控制台落盘（上架持久化）；已过 validate，可直接回池
    config,
  });
});
