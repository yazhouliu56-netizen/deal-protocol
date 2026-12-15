import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { completeText } from "@/adapters/ai/gateway/engine";
import { withTimeout } from "@/lib/with-timeout";
import {
  assessSkillsRiskByRules,
  capCoreSkillTags,
  extractSkillTagsByRules,
  mergeRiskTier,
  skillsGateFor,
  type SkillsRiskTier,
} from "@/base/safe/skills-audit";
import { syncProviderCategoriesForUser } from "@/lib/provider/supply-sync";
import { checkContentCompliance, COMPLIANCE_MESSAGE } from "@/base/safe/content-compliance";
import { loadComplianceContext } from "@/lib/compliance/context";
import { logComplianceHit } from "@/lib/compliance/audit-log";

/**
 * POST /api/provider/skills/audit（3A Task1 · LLM 技能能力预审与风险门禁）
 * body: { text } 或 { skills: string[] }（大白话自述优先 text）
 * → { tags, riskTier, gate, needsCertificate, source, persisted }
 *
 * 预审员 = 统一网关 classify 轻量链（最快模型优先）；无 AI 时规则核兜底。
 * 合并规则：risk = max(规则分级, LLM 分级)——LLM 不得把规则命中的高敏降级；
 * high → gate=CERT_REQUIRED（接单时 assign 以 SKILLS_CERT_REQUIRED 拦截，
 * 除非 profiles.verification_certificates 非空）。结果落 profiles 技能档案列。
 */

const AUDIT_SYSTEM_PROMPT = `你是 OTO 本地服务平台的技能能力预审员。从用户自述里提取结构化技能标签，并评估行业风险：
- riskTier=high：法定持证/高敏行业（医疗、高压电工、特种作业、驾驶、电梯、燃气等）；
- riskTier=medium：需经验技能（维修安装、搬运、宠物护理、按摩等）；
- riskTier=low：日常杂活（保洁、收纳、陪伴、跑腿等）。
只输出 JSON：{"tags":["标签",...],"riskTier":"low|medium|high","summary":"一句话结论"}，不要 markdown 围栏。`;

function parseLlmAudit(content: string): { tags: string[]; riskTier: SkillsRiskTier } | null {
  try {
    const fence = content.match(/```(?:json)?\s*([\s\S]*?)```/);
    const raw = fence ? fence[1] : content;
    const j = JSON.parse(raw) as { tags?: unknown; riskTier?: unknown };
    const tags = Array.isArray(j.tags)
      ? capCoreSkillTags(j.tags.filter((t): t is string => typeof t === "string").map((t) => t.trim().slice(0, 30)).filter(Boolean))
      : [];
    const riskTier =
      j.riskTier === "high" || j.riskTier === "medium" || j.riskTier === "low" ? j.riskTier : null;
    if (!riskTier) return null;
    return { tags, riskTier };
  } catch {
    return null;
  }
}

export const POST = withAuth(async (req: Request, user) => {
  const body = (await req.json().catch(() => ({}))) as { text?: unknown; skills?: unknown };
  const fromSkills = Array.isArray(body.skills)
    ? body.skills.filter((s): s is string => typeof s === "string").join("、")
    : "";
  const text = (typeof body.text === "string" && body.text.trim() ? body.text : fromSkills).trim();
  if (!text) {
    return NextResponse.json({ error: "skills text required" }, { status: 400 });
  }
  if (text.length > 2000) {
    return NextResponse.json({ error: "text too long (<=2000 chars)" }, { status: 400 });
  }

  // 12 批三级合规（技能自述全链覆盖）：🔴违法红线拦截不走预审落库；🟠偏好放行 + 审计留痕。
  {
    const comp = checkContentCompliance(text, await loadComplianceContext());
    if (comp.tier !== "ok") {
      await logComplianceHit({ userId: user.id, source: "skills.audit", tier: comp.tier, reasons: comp.reasons, text });
    }
    if (comp.tier === "hard") {
      return NextResponse.json(
        { error: COMPLIANCE_MESSAGE, code: "COMPLIANCE_BLOCKED", tier: comp.tier, reasons: comp.reasons },
        { status: 400 },
      );
    }
  }

  const ruleTier = assessSkillsRiskByRules(text);
  const ruleTags = extractSkillTagsByRules(text);

  let tags = ruleTags;
  let riskTier: SkillsRiskTier = ruleTier;
  let source: "llm" | "rules" = "rules";
  try {
    // 批13：统一外层超时包装（内层网关 15s + 外层 16s 兜底，与其余 AI 路由同构）
    const outcome = await withTimeout(completeText({
      task: "classify",
      messages: [
        { role: "system", content: AUDIT_SYSTEM_PROMPT },
        { role: "user", content: `自述：${text}` },
      ],
      temperature: 0.1,
      maxTokens: 512,
      timeoutMs: 15_000,
    }), 16_000, "SKILLS_AUDIT_TIMEOUT");
    if (outcome.ok) {
      const parsed = parseLlmAudit(outcome.content);
      if (parsed) {
        source = "llm";
        if (parsed.tags.length > 0) tags = parsed.tags;
        riskTier = mergeRiskTier(ruleTier, parsed.riskTier);
      }
    }
  } catch {
    // 网关异常 → 规则兜底（source 保持 rules）
  }

  const gate = skillsGateFor(riskTier);

  // 批11：核心标签收口最多 3 个（规则与 LLM 两路同口径，截断在落库前完成）
  const coreTags = capCoreSkillTags(tags);

  let persisted = false;
  try {
    const { error } = await getServiceClient()
      .from("profiles")
      .update({
        skills: coreTags,
        skills_risk_tier: riskTier,
        skills_gate: gate,
        skills_audited_at: new Date().toISOString(),
      })
      .eq("id", user.id);
    persisted = !error;
  } catch {
    persisted = false;
  }

  // 批11 断链修复：落库成功后同步进 provider_categories 供给池（推送 RPC 唯一查询源）
  if (persisted) {
    await syncProviderCategoriesForUser(user.id);
  }

  return NextResponse.json({
    tags: coreTags,
    riskTier,
    gate,
    needsCertificate: riskTier === "high",
    source,
    persisted,
  });
});
