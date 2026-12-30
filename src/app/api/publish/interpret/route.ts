import { NextResponse } from "next/server";
import { jsonChat, completeText } from "@/adapters/ai/gateway/engine";
import { configureLlmCompleteText } from "@/base/ai/llm-port";
import {
  assembleInterpret,
  buildUserText,
  INTERPRET_MAX_PHOTOS,
  interpretSystemPrompt,
  type DeliveryMode,
} from "@/base/ai/publish-interpret";
import {
  detectIntentSwitch,
  emptyDraft,
  matchIndustryInText,
  MAX_PHOTO_FACTS,
  normalizeDraft,
  normalizeGuidedFields,
  type GuidedField,
} from "@/base/order/publish-draft";
import { resolveCanonicalCategory } from "@/base/order/canonical-categories";
import { getCategorySchema, mergeDbGuideQuestions } from "@/base/order/category-schemas/index";
import { getServiceClient } from "@/lib/supabase-client";
import { findTemplateConfigByText } from "@/lib/ammo/template-config";
import { loadComplianceContext } from "@/lib/compliance/context";
import { checkRateLimit, rateLimitResponse } from "@/lib/rate-limit";
import { checkTextsCompliance, COMPLIANCE_MESSAGE } from "@/base/safe/content-compliance";
import { consumeGuestInterpretQuota, GUEST_INTERPRET_MAX_TEXT } from "@/lib/guest-interpret-quota";
import { resolveDefaults } from "@/base/memory/profile";
import { outcomeOfError, recordAiHealth } from "@/lib/ai-health";
import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";

configureLlmCompleteText(completeText);

export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * 会话发单解释器（TalkPublish R2c）。
 * 六圈定位：增长圈 × 体验圈；宪法对照 #10（LLM 不可用 → 200 + source:rules，
 * 客户端凭 nextQuestion 继续追问，永不 503 打断会话）。
 */
const RULE_INTERPRET = { windowMs: 60_000, maxRequests: 6 };
const MAX_PHOTO_BYTES = 700_000;

function clientIp(req: Request): string {
  const fwd = req.headers.get("x-forwarded-for");
  if (fwd) return fwd.split(",")[0].trim();
  return req.headers.get("x-real-ip")?.trim() || "unknown";
}

function validPhoto(v: unknown): v is string {
  if (typeof v !== "string" || !v.startsWith("data:image/")) return false;
  const comma = v.indexOf(",");
  if (comma < 0) return false;
  return v.length - comma - 1 <= Math.ceil((MAX_PHOTO_BYTES * 4) / 3) + 64;
}

async function visionFacts(photoDataUrl: string): Promise<string[]> {
  // 批13：视觉健康日志；批19C：统一视觉网关路由（环境配置优先国产视觉，缺省 Gemini 已测通链路）
  const startedAt = Date.now();
  const { resolveVisionRoute, visionRouteHeaders } = await import("@/lib/ai/vision-router");
  const route = resolveVisionRoute();
  const key = process.env[route.apiKeyEnv];
  if (!key) {
    void recordAiHealth("vision_facts", "skipped", 0, { reason: "no_key" });
    return [];
  }
  try {
    const res = await fetch(route.endpoint, {
      method: "POST",
      headers: visionRouteHeaders(process.env as Record<string, string | undefined>, route),
      body: JSON.stringify({
        model: route.model,
        messages: [
          {
            role: "user",
            content: [
              {
                type: "text",
                text: "你是发单助手。看照片，用中文列出与本地生活服务相关的客观事实（物品/脏乱/数量/状况），只回JSON：{\"facts\":[\"...\"]}，最多3条，每条20字内；无关返回{\"facts\":[]}。",
              },
              { type: "image_url", image_url: { url: photoDataUrl } },
            ],
          },
        ],
        temperature: 0,
        max_tokens: 200,
      }),
      signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) {
      void recordAiHealth("vision_facts", "fail", Date.now() - startedAt, { status: String(res.status) });
      return [];
    }
    const data = (await res.json().catch(() => null)) as {
      choices?: Array<{ message?: { content?: unknown } }>;
    } | null;
    const content = data?.choices?.[0]?.message?.content;
    if (typeof content !== "string") return [];
    const parsed = JSON.parse(content) as { facts?: unknown };
    if (!Array.isArray(parsed.facts)) return [];
    const facts = parsed.facts
      .filter((f): f is string => typeof f === "string" && f.trim().length > 0)
      .map((f) => f.trim().slice(0, 60))
      .slice(0, MAX_PHOTO_FACTS);
    void recordAiHealth("vision_facts", facts.length > 0 ? "ok" : "empty", Date.now() - startedAt);
    return facts;
  } catch (e) {
    void recordAiHealth("vision_facts", outcomeOfError(e), Date.now() - startedAt);
    return [];
  }
}

/** 可选鉴权：游客放行但走配额与零 vision 降级；登录态走原链路。会话解析失败按游客处理。返回用户 id 或 null。 */
async function resolveOptionalUser(): Promise<string | null> {
  try {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    if (!url || !anon) return null;
    const cookieStore = await cookies();
    const supabase = createServerClient(url, anon, {
      cookies: {
        getAll: () => cookieStore.getAll(),
        setAll: () => {},
      },
    });
    const { data } = await supabase.auth.getUser();
    return data.user?.id ?? null;
  } catch {
    return null;
  }
}

/**
 * 模块9 模板引导注入（根治第 2 刀降级）：Canonical Schema 为唯一结构源，
 * DB guide_questions 仅补充独有键（同键整条丢弃、companionTime→duration 别名、宠物旧选项不覆盖冻结中文）；
 * 无模板/读失败回原结果（静态兜底）。
 */
async function applyTemplateGuides<T extends { draft: { category?: string }; guidedFields?: GuidedField[] }>(
  result: T,
  corpus: string,
): Promise<T> {
  try {
    const svc = getServiceClient();
    const tpl = await findTemplateConfigByText(svc, result.draft?.category || corpus).catch(() => null);
    if (!tpl || tpl.guideQuestions.length === 0) return result;
    const merged = mergeDbGuideQuestions(result.guidedFields ?? [], tpl.guideQuestions, corpus);
    if (merged.length === 0 || merged.length === (result.guidedFields?.length ?? 0)) return result;
    return { ...result, guidedFields: merged };
  } catch {
    return result;
  }
}

export async function POST(req: Request) {
  const actionStartedAt = Date.now();
  const lim = checkRateLimit(`publish:interpret:${clientIp(req)}`, RULE_INTERPRET);
  if (!lim.allowed) return rateLimitResponse(lim.resetAt);
  const authedUserId = await resolveOptionalUser();
  const isAuthed = !!authedUserId;
  const isGuest = !isAuthed;

  let body: {
    text?: unknown;
    history?: unknown;
    draft?: unknown;
    photos?: unknown;
    guidedFields?: unknown;
    intentAction?: unknown;
    deliveryMode?: unknown;
    onlineOnly?: unknown;
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "bad request" }, { status: 400 });
  }
  const text = typeof body.text === "string" ? body.text.trim().slice(0, isGuest ? GUEST_INTERPRET_MAX_TEXT : 800) : "";
  const history = Array.isArray(body.history)
    ? body.history.filter((h): h is string => typeof h === "string").slice(-6)
    : [];
  const prev = normalizeDraft(body.draft ?? emptyDraft());
  // 全链路 deliveryMode：客户端显式值优先，缺省由装配层按类目 onlineOnly 兜底推导
  const requestedDeliveryMode: DeliveryMode | undefined =
    body.deliveryMode === "online" || body.deliveryMode === "onsite" || body.deliveryMode === "buddy"
      ? body.deliveryMode
      : body.onlineOnly === true
        ? "online"
        : undefined;
  // 游客严禁照片视觉识别（visionFacts 高耗）：传图参数直接丢弃，不触模型。
  const photos = !isGuest && Array.isArray(body.photos)
    ? body.photos.filter(validPhoto).slice(0, INTERPRET_MAX_PHOTOS)
    : [];
  if (!text && photos.length === 0) {
    return NextResponse.json({ error: "text or photos required" }, { status: 400 });
  }

  // 12 批三级合规（对话发单输入）：违法红线当场拦截不生成草案；场景偏好放行（前端温和提醒 + 审计留痕）。
  {
    const guidedVals = Array.isArray(body.guidedFields)
      ? (body.guidedFields as Array<{ value?: unknown }>).map((g) => (typeof g?.value === "string" ? g.value : ""))
      : [];
    const comp = checkTextsCompliance([text, ...guidedVals], {
      ...(await loadComplianceContext()),
      category: typeof prev.category === "string" ? prev.category : null,
    });
    if (comp.tier !== "ok") {
      const { logComplianceHit } = await import("@/lib/compliance/audit-log");
      await logComplianceHit({
        source: "interpret",
        tier: comp.tier,
        reasons: comp.reasons,
        text,
        categoryKey: typeof prev.category === "string" ? prev.category : null,
      });
    }
    if (comp.tier === "hard") {
      return NextResponse.json(
        { error: COMPLIANCE_MESSAGE, code: "COMPLIANCE_BLOCKED", tier: comp.tier, reasons: comp.reasons },
        { status: 400 },
      );
    }
  }

  // 模块1 游客配额：按 IP 每 24h 最多 3 次真实 AI 调用；超额走本地规则应答，零 LLM 消耗。
  let guestRemaining: number | undefined;
  if (isGuest) {
    const q = await consumeGuestInterpretQuota(clientIp(req));
    guestRemaining = q.remaining;
    if (!q.allowed) {
      const guidedStatus0 = normalizeGuidedFields(body.guidedFields);
      const lastAssistant0 = [...history].reverse().find((h) => h.startsWith("AI："));
      const local = assembleInterpret(prev, null, [], null, guidedStatus0, lastAssistant0 ? lastAssistant0.slice(3).trim() : null, null, { deliveryMode: requestedDeliveryMode });
      const localMerged = await applyTemplateGuides(local, text);
      return NextResponse.json({
        ...localMerged,
        photoFacts: [],
        guestQuotaExceeded: true,
        guestRemaining: 0,
      });
    }
  }

  // 根治第 2 刀：调 LLM 前确定性预解析类目，冻结 Schema 清单注入提示词（LLM 只准按 key 填值）
  const preCanonical = resolveCanonicalCategory(prev.category || text);
  const preSlots = preCanonical ? getCategorySchema(preCanonical.id)?.slots : null;
  const effectiveDeliveryMode: DeliveryMode = requestedDeliveryMode ?? (preCanonical?.onlineOnly ? "online" : "onsite");
  const [patchPack, factLists] = await Promise.all([
    (async () => {
      if (!text) return { patch: null, json: null as unknown };
      const outcome = await jsonChat([
        { role: "system", content: interpretSystemPrompt(preSlots, effectiveDeliveryMode) },
        { role: "user", content: buildUserText(history, text) },
      ]);
      if (outcome.status !== 200 || outcome.json === null) return { patch: null, json: null as unknown };
      const d = normalizeDraft(outcome.json);
      if (!d.category && !d.time && !d.area && d.budgetYuan <= 0 && !d.note) return { patch: null, json: null as unknown };
      return { patch: d, json: outcome.json as unknown };
    })(),
    Promise.all(photos.map((p) => visionFacts(p))),
  ]);
  const facts = factLists.flat().slice(0, MAX_PHOTO_FACTS);
  // 8A：客户端已确认引导值按 key 合并保留；上一轮 AI 问句从 history 末尾提取供轮换去重。
  const guidedStatus = normalizeGuidedFields(body.guidedFields);
  const lastAssistant = [...history].reverse().find((h) => h.startsWith("AI："));
  const lastAskedText = lastAssistant ? lastAssistant.slice(3).trim() : null;
  // 8A 意图切换双管：确定性关键词判定（publish-draft）∨ LLM 自报旗标 ∨ 前端示例胶囊强制旗标。
  const det = detectIntentSwitch(prev, text);
  const llmFlag = (patchPack.json as { intentAction?: unknown } | null)?.intentAction === "switch_demand";
  const clientForce = body.intentAction === "switch_demand";
  const switchInfo =
    prev.category && (det.switch || llmFlag || clientForce)
      ? {
          previousCategory: prev.category,
          newCategoryLabel:
            det.newCategoryLabel ?? matchIndustryInText(text)?.scene ?? patchPack.patch?.category ?? undefined,
          rawText: text,
        }
      : null;
  const assembled = assembleInterpret(prev, patchPack.patch, facts, patchPack.json, guidedStatus, lastAskedText, switchInfo, { deliveryMode: effectiveDeliveryMode });
  // 批13 跨会话习惯记忆注入：登录用户且草案时间为空时，按其历史时段习惯温柔默认（不覆盖手改/已填）
  let habitDefaultsApplied: string[] = [];
  let assembledWithHabit = assembled;
  if (authedUserId && assembled.draft && !assembled.draft.time?.trim()) {
    try {
      const { loadHabitMemory } = await import("@/lib/habit-memory");
      const habit = await loadHabitMemory(getServiceClient(), authedUserId);
      const resolved = resolveDefaults(
        { time: assembled.draft.time ?? "" },
        { ...habit, updatedAt: Date.now() },
      );
      if (resolved.defaulted.length > 0) {
        assembledWithHabit = { ...assembled, draft: { ...assembled.draft, time: resolved.time } };
        habitDefaultsApplied = resolved.defaulted;
      }
    } catch {
      /* 习惯记忆读取失败不阻断解读主链 */
    }
  }
  const result = await applyTemplateGuides(assembledWithHabit, `${text} ${assembledWithHabit.draft?.category ?? ""} ${assembledWithHabit.draft?.note ?? ""}`);
  // 批19A AI 动作留痕：追问轮次（history 条数）+ 耗时 + 照片数（结构化指标，不存原文）
  try {
    const { logAiAction } = await import("@/lib/ai/action-log");
    await logAiAction(getServiceClient(), {
      actionType: "interpret",
      actorUserId: authedUserId,
      status: result.draft ? "ok" : "empty",
      durationMs: Date.now() - actionStartedAt,
      adopted: null,
      metadata: {
        rounds: history.length,
        photoCount: photos.length,
        isGuest,
        intentSwitch: !!switchInfo,
        habitDefaults: habitDefaultsApplied.length,
      },
    });
  } catch {
    /* 留痕失败不阻断解读 */
  }
  return NextResponse.json({
    ...result,
    photoFacts: facts,
    ...(habitDefaultsApplied.length > 0 ? { habitDefaultsApplied } : {}),
    ...(isGuest ? { guestQuotaExceeded: false, guestRemaining: guestRemaining ?? 0 } : {}),
  });
}
