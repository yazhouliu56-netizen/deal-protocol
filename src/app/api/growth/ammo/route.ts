import { NextResponse } from "next/server";
import { generateAmmoFromSentence } from "@/adapters/ai/sentence-to-ammo";
import { persistAmmoTemplate } from "@/ammo/template-store";
import { withAuth } from "@/lib/api-auth";
import { compileAmmoPrompt } from "@/base/ai/prompt-compiler";
import { getServiceClient } from "@/lib/supabase-client";
import { checkTextsCompliance, COMPLIANCE_MESSAGE } from "@/base/safe/content-compliance";
import { loadComplianceContext } from "@/lib/compliance/context";
import { logComplianceHit } from "@/lib/compliance/audit-log";

/**
 * 增长实验 · 一句话量产（/lab 看板后端）。
 * 薄层：编译预览 + 适配器直调（缺省 gateway decompose 任务）。
 * Key 留服务端，浏览器只收 JSON（函数字段会被 JSON 自然省略）。
 */
// Phase0 F-03：量产实验台属内部调试面，收口 withAuth（无登录 401），不再对外裸奔烧模型配额。
export const POST = withAuth(async (req: Request, user) => {
  const body = (await req.json().catch(() => ({}))) as {
    sentence?: unknown;
    categoryHint?: unknown;
  };
  if (typeof body.sentence !== "string" || body.sentence.trim() === "") {
    return NextResponse.json({ error: "Missing sentence" }, { status: 400 });
  }
  const categoryHint =
    typeof body.categoryHint === "string" ? body.categoryHint : undefined;
  // 12 批三级合规（模板生成全链覆盖）：🔴红线拦截不生成弹药；🟠偏好放行 + 审计留痕。
  {
    const comp = checkTextsCompliance([body.sentence, categoryHint ?? ""], { ...(await loadComplianceContext()), category: categoryHint });
    if (comp.tier !== "ok") {
      await logComplianceHit({
        userId: user.id,
        source: "growth.ammo",
        tier: comp.tier,
        reasons: comp.reasons,
        text: body.sentence,
        categoryKey: categoryHint ?? null,
      });
    }
    if (comp.tier === "hard") {
      return NextResponse.json(
        { error: COMPLIANCE_MESSAGE, code: "COMPLIANCE_BLOCKED", tier: comp.tier, reasons: comp.reasons },
        { status: 400 },
      );
    }
  }
  const compiled = compileAmmoPrompt(body.sentence, { categoryHint });
  const result = await generateAmmoFromSentence(body.sentence, { categoryHint });
  // 3A Task3：量产成功即落库 ammo_templates（best-effort，失败不阻断响应，persisted 透出）
  let persisted = false;
  if (result.ok && result.config) {
    persisted = await persistAmmoTemplate(result.config);
  }
  // 网关 strict 决策数仓：attempts 分布落库（失败永不阻断主流程）。
  try {
    await getServiceClient().from("metric_events").insert({
      name: "growth.ammo_attempts",
      value: result.attempts,
      tags: {
        provider: result.provider ?? "none",
        ok: String(result.ok),
      },
    });
  } catch {
    /* 遥测失败静默（主流程已返回，不重试） */
  }
  return NextResponse.json({
    ...result,
    persisted,
    compiled: {
      targetCategory: compiled.targetCategory,
      sanitizedInput: compiled.sanitizedInput,
      detectedLeak: compiled.detectedLeak,
      systemPrompt: compiled.systemPrompt,
      userPrompt: compiled.userPrompt,
    },
  });
});
