import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { isAdminProfile } from "@/lib/role";
import { completeText } from "@/adapters/ai/gateway/engine";
import { timeoutRejection } from "@/lib/with-timeout";
import { scrubPiiForModel } from "@/base/risk/pii-scrub";
import { extractJsonObject } from "@/base/ai/json-extract";
import { containsHardBlockRoot } from "@/base/safe/content-compliance";

/**
 * 模块10 AI 合规二审助手（管理员台）：对某条审计命中做上下文复核，
 * 给出"建议加入场景白名单"或"维持提示"的确定性 JSON 建议（仅供管理员一键采纳，不自动生效）。
 */
export const POST = withAuth(async (req: Request, user) => {
  const svc = getServiceClient();
  const { data: profile } = await svc.from("profiles").select("role, roles").eq("id", user.id).maybeSingle();
  if (!isAdminProfile(profile as { role?: string; roles?: unknown } | null)) {
    return NextResponse.json({ error: "仅管理员可访问" }, { status: 403 });
  }
  const body = (await req.json().catch(() => ({}))) as { id?: unknown; excerpt?: unknown; reasons?: unknown; categoryKey?: unknown };
  const id = typeof body.id === "string" ? body.id : "";
  let excerpt = typeof body.excerpt === "string" ? body.excerpt : "";
  let reasons: string[] = Array.isArray(body.reasons) ? (body.reasons as string[]) : [];
  let categoryKey = typeof body.categoryKey === "string" ? body.categoryKey : "";
  if (id) {
    const { data: row } = await svc
      .from("compliance_audit_logs")
      .select("masked_excerpt, reasons, category_key")
      .eq("id", id)
      .maybeSingle();
    const r = row as { masked_excerpt?: string; reasons?: string[]; category_key?: string } | null;
    if (r) {
      excerpt = excerpt || r.masked_excerpt || "";
      if (reasons.length === 0 && Array.isArray(r.reasons)) reasons = r.reasons;
      categoryKey = categoryKey || r.category_key || "";
    }
  }
  if (!excerpt.trim()) {
    return NextResponse.json({ error: "缺少待复核文本" }, { status: 400 });
  }
  // 全站重整第 4A 批：送审自由文本先过 scrubPiiForModel 脱敏（网关层亦有统一脱敏，此处显式收口）。
  const safeExcerpt = scrubPiiForModel(excerpt.slice(0, 300));
  const safeReasons = scrubPiiForModel(reasons.join("、"));
  const safeCategory = scrubPiiForModel(categoryKey);
  try {
    const raw = await Promise.race([
      completeText({
        task: "judge",
        jsonMode: true,
        messages: [
          {
            role: "system",
            content:
              "你是内容合规复核员。平台三级合规可能误伤正常行业用语（如按摩/陪诊/摄影等合法商业表达）。只回 JSON：{\"verdict\":\"whitelist\"|\"keep\",\"reason\":\"一句话理由\",\"pattern\":\"建议加白的词条（没有则空）\"}。明确违法内容（性交易/涉毒/诈骗/未成年/无证行医/偷拍）必须 keep。",
          },
          {
            role: "user",
            content: `命中理由：${safeReasons || "（无）"}\n场景类目：${safeCategory}\n文本摘录：${safeExcerpt}`,
          },
        ],
        temperature: 0.1,
        maxTokens: 200,
        timeoutMs: 6000,
      }) as Promise<{ content?: string } | string>,
      timeoutRejection(7000, "AI_RECHECK_TIMEOUT"),
    ]) as { content?: string } | string;
    const text = typeof raw === "string" ? raw : (raw?.content ?? "");
    const parsed = extractJsonObject<{ verdict?: unknown; reason?: unknown; pattern?: unknown }>(text);
    if (!parsed) throw new Error("unparseable");
    const suggestedPattern = typeof parsed.pattern === "string" ? parsed.pattern.slice(0, 60) : "";
    // 红线兜底：AI 建议加白词条含硬拦截根词时强制降级 keep（绝不产出可压硬规则的建议）。
    const dangerPattern = suggestedPattern.length > 0 && containsHardBlockRoot(suggestedPattern);
    const verdict = parsed.verdict === "whitelist" && !dangerPattern ? "whitelist" : "keep";
    // 批19A AI 留痕（合规二审）
    try {
      const { logAiAction } = await import("@/lib/ai/action-log");
      await logAiAction(svc, {
        actionType: "compliance_ai_review",
        actorUserId: user.id,
        status: "ok",
        metadata: { verdict, hasPattern: typeof parsed.pattern === "string" && parsed.pattern.length > 0 },
      });
    } catch {
      /* 留痕失败不阻断 */
    }
    return NextResponse.json({
      verdict,
      reason: typeof parsed.reason === "string" ? parsed.reason.slice(0, 160) : "",
      pattern: dangerPattern ? "" : suggestedPattern,
    });
  } catch {
    return NextResponse.json({ available: false, verdict: "keep", reason: "AI 二审暂不可用，可人工判断后加白", pattern: "" });
  }
});
