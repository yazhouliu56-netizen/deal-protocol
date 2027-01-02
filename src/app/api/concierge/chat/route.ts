import { NextResponse } from "next/server";
import { jsonChat, streamChat, completeText } from "@/adapters/ai/gateway/engine";
import { configureLlmCompleteText } from "@/base/ai/llm-port";
import {
  assembleInterpret,
  buildUserText,
  interpretSystemPrompt,
  type DeliveryMode,
} from "@/base/ai/publish-interpret";
import {
  detectIntentSwitch,
  emptyDraft,
  normalizeDraft,
  normalizeGuidedFields,
} from "@/base/order/publish-draft";
import { resolveCanonicalCategory } from "@/base/order/canonical-categories";
import { getCategorySchema } from "@/base/order/category-schemas/index";
import { suggestPrice } from "@/base/pricing/suggest-price";
import { loadComplianceContext } from "@/lib/compliance/context";
import { checkRateLimit, checkRateLimitDb, rateLimitResponse } from "@/lib/rate-limit";
import { GUEST_INTERPRET_MAX_TEXT } from "@/lib/guest-interpret-quota";
import {
  checkTextsCompliance,
  collectStrings,
  COMPLIANCE_MESSAGE,
} from "@/base/safe/content-compliance";
import {
  buildButlerSystemPrompt,
  buildFallbackReply,
  buildHouseholdPromptLines,
  detectMemorySuggestion,
  draftHasCategory,
  formatSseEvent,
  guidedValueMap,
  isServiceIntent,
  normalizeHistory,
  parseSseDelta,
  sanitizeHouseholdSummary,
} from "@/lib/concierge/logic";
import type { ConciergeActionPayload } from "@/lib/concierge/types";
import { sanitizeButlerName } from "@/lib/concierge/types";
import { conciergeClientIp, loadServerHouseholdSummary, resolveOptionalUser } from "@/lib/concierge/server";
import { getPendingOrderSummary } from "@/lib/concierge/cloud-sync-snapshot";
import { getServiceClient } from "@/lib/supabase-client";
import { detectRecurringGoalIntent } from "@/base/concierge/proactive-engine";
import { planToolCalls } from "@/lib/concierge/tool-plan";
import { executeConciergeTools } from "@/lib/concierge/tool-runner";
import { distillAndCompactWorkspace, loadMemoryContext } from "@/lib/concierge/memory-distiller";
import type { ToolTraceStep } from "@/base/concierge/harness";
configureLlmCompleteText(completeText);
export const runtime = "nodejs";
export const maxDuration = 60;
/**
 * 小肥肥管家对话（第 1 切片）：SSE 双轨响应。
 * 六圈定位：L3 会话理解层（复用 publish-interpret 装配）+ L1 触达（管家工作台）。
 * 宪法对照：#7 LLM 介入会话理解但交易语义只走确定性装配；#8 家庭摘要入模前脱敏；
 * #10 流式不可用时 jsonChat/本地模板三级回落，接口永不挂死。
 * 事件：status（阶段）→ delta（人话增量）→ action（结构化微卡片/记忆建议）→ done。
 */
const RULE_CONCIERGE = { windowMs: 60_000, maxRequests: 6 };
const GUEST_CONCIERGE_LIMIT = { windowMs: 24 * 60 * 60 * 1000, maxRequests: 10 } as const;
const clientIp = conciergeClientIp;
export async function POST(req: Request) {
  const lim = checkRateLimit(`concierge:chat:${clientIp(req)}`, RULE_CONCIERGE);
  if (!lim.allowed) return rateLimitResponse(lim.resetAt);
  const authedUserId = await resolveOptionalUser();
  const isGuest = !authedUserId;
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "bad request" }, { status: 400 });
  }
  const message =
    typeof body.message === "string" ? body.message.trim().slice(0, isGuest ? GUEST_INTERPRET_MAX_TEXT : 800) : "";
  if (!message) return NextResponse.json({ error: "message required" }, { status: 400 });
  const history = normalizeHistory(body.history);
  const prev = normalizeDraft(body.currentDraft ?? emptyDraft());
  const guidedStatus = normalizeGuidedFields(body.guidedFields);
  const butlerName = sanitizeButlerName(body.butlerName);
  const requestedDeliveryMode: DeliveryMode | undefined =
    body.deliveryMode === "online" || body.deliveryMode === "onsite" || body.deliveryMode === "buddy"
      ? body.deliveryMode
      : undefined;
  // 三级合规前置（与 interpret/demands 同口径）：违法红线当场拦截，绝不放行生成。
  {
    const comp = checkTextsCompliance(collectStrings(body), {
      ...(await loadComplianceContext()),
      category: prev.category?.trim() ? prev.category : null,
    });
    if (comp.tier !== "ok") {
      const { logComplianceHit } = await import("@/lib/compliance/audit-log");
      await logComplianceHit({
        source: "concierge.chat",
        tier: comp.tier,
        reasons: comp.reasons,
        text: message,
        categoryKey: prev.category?.trim() ? prev.category : null,
      }).catch(() => {});
    }
    if (comp.tier === "hard") {
      return NextResponse.json(
        { error: COMPLIANCE_MESSAGE, code: "COMPLIANCE_BLOCKED", tier: comp.tier, reasons: comp.reasons },
        { status: 400 },
      );
    }
  }
  // 游客日配额（复刻 interpret 防刷口径，独立键位互不挤占）：超额走本地规则装配零 LLM。
  let guestRemaining: number | undefined;
  let guestQuotaExceeded = false;
  if (isGuest) {
    const q = await checkRateLimitDb(`guest-concierge:${clientIp(req)}`, GUEST_CONCIERGE_LIMIT);
    guestRemaining = q.remaining;
    if (!q.allowed) {
      guestQuotaExceeded = true;
      guestRemaining = 0;
    }
  }
  const useLlm = !guestQuotaExceeded;
  const clientSummary = sanitizeHouseholdSummary(body.householdSummary);
  const serverSummary = authedUserId ? await loadServerHouseholdSummary(authedUserId) : {};
  const householdSummary = { ...clientSummary, ...serverSummary };
  const householdLines = buildHouseholdPromptLines(householdSummary);
  // 第 2 切片：登录用户把待拍板报价数/待托管合同概要（非敏感摘要）喂进管家上下文，语气自然衔接。
  const orderLines = authedUserId ? await getPendingOrderSummary(authedUserId, getServiceClient()).catch(() => [] as string[]) : [];
  // 第 5 切片：个人蒸馏备忘 + 长对话折叠摘要（登录专属，失败按空记忆降级）。
  const memoryCtx = authedUserId ? await loadMemoryContext(authedUserId, getServiceClient()).catch(() => null) : null;
  const memorySuggestion = detectMemorySuggestion(message);
  const serviceInitial = isServiceIntent(message, prev.category);
  // 第 3 切片：长期委托意图（周期词 + 服务诉求）命中时，在 action 附一键保存建议。
  const goalIntent = detectRecurringGoalIntent(message);
  const goalSaveSuggestion = serviceInitial && goalIntent ? goalIntent : null;
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: string, payload: unknown) => {
        if (req.signal.aborted) return;
        controller.enqueue(encoder.encode(formatSseEvent(event, payload)));
      };
      const aborted = () => req.signal.aborted;
      try {
        send("status", { step: "reading_memory", label: "正在智能检索真实记录" });
        // 第 5 切片工具环：快轨优先，未命中且查询类才轻量规划（8s 兜底）；执行后立即亮轨迹。
        const toolPlan = await planToolCalls({ message, isGuest, useLlm }).catch(() => []);
        const toolResult = toolPlan.length
          ? await executeConciergeTools({ toolCalls: toolPlan, userId: authedUserId, householdGroupId: body.householdGroupId && typeof body.householdGroupId === "string" ? body.householdGroupId : null, messageText: message, svc: getServiceClient() }).catch(() => null)
          : null;
        const toolTrace: ToolTraceStep[] = toolResult?.toolTrace ?? [];
        if (toolTrace.length) send("status", { step: "tool_trace", label: `已核查 ${toolTrace.length} 项真实记录`, toolTrace });
        // 轻记忆蒸馏：回复生成期间非阻塞运行，收口前有界等待（不阻塞人话回复）。
        const distillPromise = authedUserId
          ? distillAndCompactWorkspace(authedUserId, getServiceClient(), { extraMessages: [{ role: "user", content: message }] }).catch(() => null)
          : null;
        // 服务需求装配：与 interpret 路由同源（预解析类目 → jsonChat 补丁 → 确定性装配）。
        const preCanonical = resolveCanonicalCategory(prev.category || message);
        const effectiveDeliveryMode: DeliveryMode =
          requestedDeliveryMode ?? (preCanonical?.onlineOnly ? "online" : "onsite");
        let patch: ReturnType<typeof normalizeDraft> | null = null;
        let extrasRaw: unknown = null;
        if (serviceInitial && useLlm) {
          const outcome = await jsonChat([
            {
              role: "system",
              content: interpretSystemPrompt(
                preCanonical ? getCategorySchema(preCanonical.id)?.slots : null,
                effectiveDeliveryMode,
              ),
            },
            {
              role: "user",
              content: buildUserText(
                history.map((h) => (h.role === "assistant" ? `AI：${h.content}` : h.content)),
                message,
              ),
            },
          ]).catch(() => null);
          if (outcome && outcome.status === 200 && outcome.json !== null) {
            const d = normalizeDraft(outcome.json);
            if (d.category || d.time || d.area || d.budgetYuan > 0 || d.note) {
              patch = d;
              extrasRaw = outcome.json;
            }
          }
        }
        const lastAssistant = [...history].reverse().find((h) => h.role === "assistant")?.content ?? null;
        const det = detectIntentSwitch(prev, message);
        const switchInfo =
          prev.category && det.switch
            ? {
                previousCategory: prev.category,
                newCategoryLabel: det.newCategoryLabel ?? patch?.category ?? undefined,
                rawText: message,
              }
            : null;
        const assembled = assembleInterpret(
          prev,
          patch,
          [],
          extrasRaw,
          guidedStatus,
          lastAssistant,
          switchInfo,
          { deliveryMode: effectiveDeliveryMode },
        );
        const includeDemand = serviceInitial || draftHasCategory(assembled.draft);
        const priceSuggestion = includeDemand
          ? suggestPrice({
              category: assembled.draft.category || message,
              guidedValues: guidedValueMap(assembled.guidedFields),
              note: assembled.draft.note,
            })
          : null;
        send("status", { step: "drafting", label: "正在整理委托卡和待确认事项" });
        // 人话回复：流式优先，失败依次回落 jsonChat 与本地模板，保证接口永不挂死。
        let yielded = false;
        // 第 5 切片入模附加层：蒸馏备忘 + 折叠摘要 + 真实工具观测（皆服务端脱敏后文本）。
        const memoryPromptParts: string[] = [];
        if (memoryCtx?.distilledMemory.length) memoryPromptParts.push(`【小肥肥记住的习惯】${memoryCtx.distilledMemory.slice(0, 8).map((m) => m.summary).join("；")}`);
        if (memoryCtx?.compactedSummary) memoryPromptParts.push(`【更早对话摘要】${memoryCtx.compactedSummary.slice(0, 900)}`);
        if (toolResult?.promptObservations) memoryPromptParts.push(`【真实记录核查结果，请据此自然回答，不要编造】\n${toolResult.promptObservations}`);
        const chatMessages: unknown[] = [
          { role: "system", content: buildButlerSystemPrompt(butlerName, householdLines, orderLines) },
          ...(memoryPromptParts.length ? [{ role: "system", content: memoryPromptParts.join("\n") }] : []),
          ...history.map((h) => ({ role: h.role, content: h.content })),
          { role: "user", content: message },
        ];
        if (useLlm && !aborted()) {
          try {
            const outcome = await streamChat(chatMessages);
            if (outcome.status === 200 && outcome.sse) {
              for (const text of parseSseDelta(outcome.sse)) {
                send("delta", { text });
                yielded = true;
              }
            } else if (outcome.status === 200 && outcome.stream) {
              const reader = outcome.stream.getReader();
              const decoder = new TextDecoder();
              let residual = "";
              for (;;) {
                const { done, value } = await reader.read();
                if (done) break;
                if (aborted()) break;
                residual += decoder.decode(value, { stream: true });
                const lines = residual.split(/\r?\n/);
                residual = lines.pop() ?? "";
                for (const text of parseSseDelta(lines.join("\n"))) {
                  send("delta", { text });
                  yielded = true;
                }
              }
              for (const text of parseSseDelta(residual)) {
                send("delta", { text });
                yielded = true;
              }
            }
          } catch {
            yielded = false;
          }
        }
        if (!yielded && useLlm && !aborted()) {
          try {
            const outcome = await jsonChat(chatMessages);
            if (outcome.status === 200 && outcome.json !== null) {
              const obj = outcome.json as Record<string, unknown>;
              const text =
                typeof outcome.json === "string"
                  ? outcome.json
                  : typeof obj.reply === "string"
                    ? obj.reply
                    : typeof obj.content === "string"
                      ? obj.content
                      : typeof obj.text === "string"
                        ? obj.text
                        : "";
              if (text.trim()) {
                send("delta", { text: text.trim().slice(0, 600) });
                yielded = true;
              }
            }
          } catch {
            /* 继续回落本地模板 */
          }
        }
        if (!yielded && !aborted()) {
          send("delta", {
            text: buildFallbackReply({
              butlerName,
              memorySuggestion,
              isService: includeDemand,
              question: includeDemand ? assembled.question : null,
              draftReady: includeDemand && assembled.missing.length === 0 && draftHasCategory(assembled.draft),
            }),
          });
        }
        const action: ConciergeActionPayload = {
          ...(includeDemand
            ? {
                demand: {
                  draft: assembled.draft,
                  missing: assembled.missing,
                  question: assembled.question,
                  guidedFields: assembled.guidedFields,
                  suggestedStages: assembled.suggestedStages,
                  liveProtocolPreview: assembled.liveProtocolPreview,
                  smartPromises: assembled.smartPromises,
                  priceSuggestion: priceSuggestion
                    ? {
                        minYuan: priceSuggestion.minYuan,
                        maxYuan: priceSuggestion.maxYuan,
                        recommendedYuan: priceSuggestion.recommendedYuan,
                        floorYuan: priceSuggestion.floorYuan,
                        basis: priceSuggestion.basis,
                        tierLabel: priceSuggestion.tierLabel,
                      }
                    : null,
                },
              }
            : {}),
          ...(memorySuggestion ? { memorySuggestion } : {}),
          ...(goalSaveSuggestion ? { goalSaveSuggestion } : {}),
          ...(toolTrace.length ? { toolTrace } : {}),
        };
        if (includeDemand || memorySuggestion || goalSaveSuggestion || toolTrace.length) send("action", action);
        if (distillPromise) await Promise.race([distillPromise, new Promise((r) => setTimeout(r, 2500))]).catch(() => {});
        send("done", {
          ...(isGuest ? { guestRemaining: guestRemaining ?? 0, guestQuotaExceeded } : {}),
          hasMemorySuggestion: !!memorySuggestion,
          toolCount: toolTrace.length,
        });
      } catch {
        // 流内兜底：任何异常都回落模板回复并正常收口，绝不让 SSE 断在半路。
        try {
          send("delta", {
            text: buildFallbackReply({
              butlerName,
              memorySuggestion,
              isService: serviceInitial,
              question: null,
              draftReady: false,
            }),
          });
          send("done", { ...(isGuest ? { guestRemaining: guestRemaining ?? 0 } : {}) });
        } catch {
          /* 控制器已关：静默收口 */
        }
      } finally {
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      }
    },
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
