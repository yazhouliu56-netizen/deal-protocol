import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { extractDomainFocus } from "@/lib/demand/domain-focus";
import { completeText } from "@/adapters/ai/gateway/engine";
import { timeoutRejection } from "@/lib/with-timeout";
import { buildProviderOrderCopilot, type ProviderOrderCopilot } from "@/base/matching/provider-copilot";
import { suggestPrice } from "@/base/pricing/suggest-price";
import { maskEvidencePii } from "@/base/ai/evidence-normalize";
import { checkTextsCompliance } from "@/base/safe/content-compliance";
import { loadComplianceContext } from "@/lib/compliance/context";
import { loadProviderSoftProfilesMap } from "@/lib/matching/soft-profile-service";
import { getMaskedHouseholdTaboosMap } from "@/lib/household/service";

/**
 * 模块10 服务方 AI 报价方案帮写：结合需求要点（标题/类目侧重点/描述）生成专业接单说明草稿。
 * 有大模型走网关（短超时），失败/未配置回落高质量模板合成（确定性、零编造政策）。
 * POST /api/provider/quote-advice { demandId, distanceKm? } → { message, source }
 * 第3切片追加（向后兼容）：登录者本人软画像 + 脱敏家庭禁忌 + 参考价区间确定性构建 copilot 洞察卡，
 * 以新增字段 `copilot` 追加返回（旧字段名/状态码不变）；copilotOnly=true 时跳过润色只回确定性卡。
 */
export const POST = withAuth(async (req: Request, user) => {
  const body = (await req.json().catch(() => ({}))) as { demandId?: unknown; distanceKm?: unknown; copilotOnly?: unknown };
  const demandId = typeof body.demandId === "string" ? body.demandId : "";
  if (!demandId) return NextResponse.json({ error: "缺少 demandId" }, { status: 400 });
  const copilotOnly = body.copilotOnly === true;
  const distanceKm = typeof body.distanceKm === "number" && Number.isFinite(body.distanceKm) ? body.distanceKm : null;

  const svc = getServiceClient();
  const { data: demand } = await svc
    .from("demands")
    .select("id, title, description, price, budget, protocol_id, account_group_id")
    .eq("id", demandId)
    .maybeSingle();
  const d = demand as {
    title?: string; description?: string | null; price?: number | null; budget?: number | null;
    protocol_id?: string | null; account_group_id?: string | null;
  } | null;
  if (!d) return NextResponse.json({ error: "需求不存在" }, { status: 404 });

  let scene = "本地服务";
  let tags: string[] = [];
  let categoryFields: unknown = null;
  if (d.protocol_id) {
    const { data: proto } = await svc.from("protocols").select("category_fields").eq("id", d.protocol_id).maybeSingle();
    categoryFields = (proto as { category_fields?: unknown } | null)?.category_fields ?? null;
    const focus = extractDomainFocus(categoryFields);
    if (focus) {
      scene = focus.scene ?? scene;
      tags = focus.tags ?? [];
    }
  }
  const title = d.title ?? "本次需求";
  const desc = String(d.description ?? "").slice(0, 300);
  const tagText = tags.length > 0 ? tags.slice(0, 4).join("、") : "按约履约、完工留痕";

  // 第3切片：本人画像/技能资质/脱敏禁忌/参考价并行安全读取，任一失败降级中性卡，绝不越权读他人私有数据
  let copilot: ProviderOrderCopilot | null = null;
  try {
    const [softMap, meRow, policeRows, tabooMap] = await Promise.all([
      loadProviderSoftProfilesMap([user.id]).catch(() => new Map()),
      Promise.resolve(svc.from("profiles").select("skills, verification_status").eq("id", user.id).maybeSingle())
        .then((r) => (r as unknown as { data: { skills?: unknown; verification_status?: unknown } | null }).data)
        .catch(() => null),
      Promise.resolve(svc.from("provider_qualifications").select("verified, expires_at")
        .eq("user_id", user.id).eq("qualification_type", "police_clearance").eq("category", "general"))
        .then((r) => ((r as unknown as { data: Array<{ verified?: unknown; expires_at?: unknown }> | null }).data ?? []))
        .catch(() => [] as Array<{ verified?: unknown; expires_at?: unknown }>),
      d.account_group_id
        ? getMaskedHouseholdTaboosMap(svc, [d.account_group_id]).catch(() => new Map<string, string[]>())
        : Promise.resolve(new Map<string, string[]>()),
    ]);
    const soft = softMap.get(user.id);
    const policeOk = policeRows.some((q) => {
      if (q.verified !== true) return false;
      const exp = q.expires_at ? Date.parse(String(q.expires_at)) : NaN;
      return Number.isNaN(exp) || exp > Date.now();
    });
    const suggestion = suggestPrice({ category: scene, note: desc });
    copilot = buildProviderOrderCopilot(
      {
        title,
        description: typeof d.description === "string" ? d.description : null,
        category: scene,
        homeRules: categoryFields,
        householdTaboos: d.account_group_id ? (tabooMap.get(d.account_group_id) ?? []) : [],
        budgetYuan: typeof d.price === "number" ? d.price : typeof d.budget === "number" ? d.budget : null,
        priceMinYuan: suggestion.minYuan,
        priceMaxYuan: suggestion.maxYuan,
      },
      {
        softTags: soft?.soft_tags,
        traitScores: soft?.trait_scores,
        responseReliability: soft ? Number(soft.response_reliability) : null,
        skills: Array.isArray(meRow?.skills) ? (meRow.skills as unknown[]).filter((s: unknown): s is string => typeof s === "string") : [],
        verified: meRow?.verification_status === "approved",
        hasPoliceClearance: policeOk,
      },
    );
  } catch {
    copilot = null;
  }

  if (copilotOnly && copilot) {
    return NextResponse.json({ message: copilot.suggestedReply, source: "copilot", copilot });
  }

  const templateMessage =
    copilot?.suggestedReply ??
    `您好，我是${scene}服务方。针对「${title}」的${tagText}要求，我将按约定时间办理，完工提供照片与说明留痕并配合验收${distanceKm != null ? `；距您约 ${Math.round(distanceKm * 10) / 10} 公里，可按时到达` : ""}。如有特殊要求可随时沟通调整，期待为您服务。`;

  try {
    const extraHints = copilot
      ? `\n服务者自身已证实特质：${copilot.matchedStrengths.join("、") || "（无）"}\n家庭关键提示：${copilot.tabooHighlights.join("；") || "（无）"}`
      : "";
    const raw = await Promise.race([
      completeText({
        task: "decompose",
        messages: [
          {
            role: "system",
            content:
              "你是本地生活服务平台的报价方案助手。基于给定需求要点写一段 2-3 句专业接单说明（亲切可信、突出履约与售后留痕，不承诺平台外价格政策、不编造资质）。只回正文，不要解释。",
          },
          {
            role: "user",
            content: `类目：${scene}\n需求标题：${title}\n核心要求：${tagText}\n描述：${desc || "（无）"}${extraHints}${distanceKm != null ? `\n服务方距需求地约 ${Math.round(distanceKm * 10) / 10} 公里` : ""}`,
          },
        ],
        temperature: 0.4,
        maxTokens: 200,
        timeoutMs: 5000,
      }) as Promise<{ content?: string } | string>,
      timeoutRejection(5500, "QUOTE_ADVICE_TIMEOUT"),
    ]) as { content?: string } | string;
    const text = maskEvidencePii(String(typeof raw === "string" ? raw : (raw?.content ?? "")).trim()).slice(0, 500);
    if (text.length >= 20) {
      const comp = checkTextsCompliance([text], { ...(await loadComplianceContext()), category: null });
      if (comp.tier !== "hard") {
        return NextResponse.json(copilot ? { message: text, source: "llm", copilot } : { message: text, source: "llm" });
      }
    }
  } catch {
    /* 回落模板合成 */
  }
  return NextResponse.json(copilot ? { message: templateMessage, source: "template", copilot } : { message: templateMessage, source: "template" });
});
