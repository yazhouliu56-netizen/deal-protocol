/**
 * 第 2/3 次免费修改范围建议落痕（第 5 刀，IO 层）：
 * - 退回成功后由路由层调用：读合同 terms + 里程碑标题组装范围摘要 →
 *   adviseRevisionScope 纯函数判定 → 建议合并写入 terms.revisionScopeAdvice（CAS 合并，不覆盖既有条款）；
 * - 仅提示与留痕：落库失败静默（返回建议供响应携带），绝不阻断已成功的退回结论。
 */
import { adviseRevisionScope, type RevisionScopeAdvice } from "@/base/contracts/revision-scope-advice";
import { enhanceRevisionScopeAdvice } from "@/lib/ai/scope-semantic";
import type { getServiceClient } from "@/lib/supabase-client";

type Svc = ReturnType<typeof getServiceClient>;

function parseTermsObj(raw: unknown): Record<string, unknown> {
  if (!raw) return {};
  if (typeof raw === "string") {
    try {
      const v = JSON.parse(raw) as unknown;
      return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }
  return typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
}

/** terms → 范围摘要文本（标题 + 分期名/验收 + 自定义条款），截断有界供纯函数比对。 */
export function buildRevisionScopeSummary(
  terms: Record<string, unknown>,
  milestoneTitle?: string | null,
): string {
  const parts: string[] = [];
  if (typeof terms.title === "string" && terms.title.trim()) parts.push(terms.title.trim());
  if (milestoneTitle && milestoneTitle.trim()) parts.push(milestoneTitle.trim());
  const stages = terms.stages;
  if (Array.isArray(stages)) {
    for (const s of stages.slice(0, 8)) {
      const st = s as { title?: unknown; acceptance?: unknown };
      const t = typeof st.title === "string" ? st.title.trim() : "";
      const a = typeof st.acceptance === "string" ? st.acceptance.trim() : "";
      if (t || a) parts.push(a ? `${t}：${a}` : t);
    }
  }
  if (typeof terms.customNotes === "string" && terms.customNotes.trim()) {
    parts.push(terms.customNotes.trim().slice(0, 200));
  }
  return parts.join("；").slice(0, 500);
}

export async function recordRevisionScopeAdvice(
  svc: Svc,
  input: {
    contractId: string;
    milestoneId: string;
    comment: string;
    round: number;
    nowIso?: string;
  },
): Promise<RevisionScopeAdvice> {
  const nowIso = input.nowIso ?? new Date().toISOString();
  let advice: RevisionScopeAdvice | null = null;
  try {
    const [{ data: crow }, { data: mrow }] = await Promise.all([
      svc.from("contracts").select("terms").eq("id", input.contractId).maybeSingle(),
      svc.from("milestone_schedules").select("title").eq("id", input.milestoneId).maybeSingle(),
    ]);
    const freshRaw = (crow as { terms?: unknown } | null)?.terms;
    const terms = parseTermsObj(freshRaw);
    const milestoneTitle = (mrow as { title?: unknown } | null)?.title;
    const scopeSummary = buildRevisionScopeSummary(
      terms,
      typeof milestoneTitle === "string" ? milestoneTitle : null,
    );
    // 4B：纯函数定档 + unclear 时语义增强（失败由包装器回纯函数；外层 catch 兜底不变）
    advice = await enhanceRevisionScopeAdvice({ scopeSummary, comment: input.comment, round: input.round });

    const marker = {
      recommendation: advice.recommendation,
      label: advice.label,
      score: advice.score,
      rationale: advice.rationale.slice(0, 3),
      round: advice.round,
      at: nowIso,
    };
    for (let attempt = 0; attempt < 2; attempt++) {
      const { data: fresh2 } = await svc.from("contracts").select("terms").eq("id", input.contractId).maybeSingle();
      const freshRaw2 = (fresh2 as { terms?: unknown } | null)?.terms;
      const merged = { ...parseTermsObj(freshRaw2), revisionScopeAdvice: marker };
      let q = svc.from("contracts").update({ terms: JSON.stringify(merged) }).eq("id", input.contractId);
      if (typeof freshRaw2 === "string") q = q.eq("terms", freshRaw2);
      const { data: updated } = await q.select("id");
      if (updated && (updated as unknown[]).length > 0) break;
    }
  } catch {
    /* 落痕失败不阻断退回结论；advice 缺失时按纯函数兜底现算 */
    advice = advice ?? adviseRevisionScope({ comment: input.comment, round: input.round });
  }
  return advice;
}
