import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { isAdminProfile } from "@/lib/role";

/**
 * 模块10 高敏资质 AI 视觉初审官（管理员）：
 * - 读图判定清晰度与工种一致性 → 建议（不自动生效，除非管理员已开启低风险自动通过）；
 * - 自动通过护栏（确定性代码）：法定高危类（高压电工/医疗/电梯/燃气/特种作业/驾驶）永不自动过、
 *   AI 未同时判清晰+一致不自动过、存疑件保留人工终审；自动过与人工过同路径落标记+通知。
 * POST /api/admin/review/ai-check { profileId, autoApprove? }
 */
const STATUTORY_HIGH_RISK_RE = /高压电工|电工证|医疗|医生|护士|电梯|燃气|特种作业|驾驶|叉车|焊工证|高空作业/;

function extractImages(raw: unknown): string[] {
  const out: string[] = [];
  const items = Array.isArray(raw) ? raw : raw ? [raw] : [];
  for (const it of items) {
    if (typeof it === "string") {
      if (it.startsWith("http") || it.startsWith("data:image/")) out.push(it);
    } else if (it && typeof it === "object") {
      const o = it as Record<string, unknown>;
      const img = [o.image, o.url, o.dataUrl].find(
        (v): v is string => typeof v === "string" && (v.startsWith("http") || v.startsWith("data:image/")),
      );
      if (img) out.push(img);
    }
  }
  return out.slice(0, 3);
}

export const POST = withAuth(async (req: Request, user) => {
  const svc = getServiceClient();
  const { data: profile } = await svc.from("profiles").select("role, roles").eq("id", user.id).maybeSingle();
  if (!isAdminProfile(profile as { role?: string; roles?: unknown } | null)) {
    return NextResponse.json({ error: "仅管理员可访问" }, { status: 403 });
  }
  const body = (await req.json().catch(() => ({}))) as { profileId?: unknown; autoApprove?: unknown };
  const profileId = typeof body.profileId === "string" ? body.profileId : "";
  if (!profileId) return NextResponse.json({ error: "缺少 profileId" }, { status: 400 });

  const { data: target } = await svc
    .from("profiles")
    .select("id, skills, skills_risk_tier, verification_certificates")
    .eq("id", profileId)
    .maybeSingle();
  const t = target as {
    skills?: string[] | null; skills_risk_tier?: string | null; verification_certificates?: unknown;
  } | null;
  if (!t) return NextResponse.json({ error: "档案不存在" }, { status: 404 });

  const images = extractImages(t.verification_certificates);
  const skillsText = (t.skills ?? []).join("、");
  const statutoryHigh = STATUTORY_HIGH_RISK_RE.test(skillsText);
  if (images.length === 0) {
    return NextResponse.json({ available: false, clear: false, consistent: false, advice: "无证书图片可初审，请人工审核", statutoryHigh, autoApproved: false });
  }

  // 批19C：统一视觉网关路由（配置优先国产视觉；缺省 Gemini 已测通链路）
  const { resolveVisionRoute, visionRouteHeaders } = await import("@/lib/ai/vision-router");
  const route = resolveVisionRoute();
  const key = process.env[route.apiKeyEnv] ?? "";
  if (!key || key === "mock") {
    return NextResponse.json({ available: false, clear: false, consistent: false, advice: "AI 视觉初审未配置，请人工审核", statutoryHigh, autoApproved: false });
  }

  let clear = false;
  let consistent = false;
  let advice = "";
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
                text: `你是资质证书初审员。服务方申报技能：${skillsText || "（未填）"}。请判断图片：1) 是否清晰可辨认文字/印章；2) 证书工种/名称是否与申报技能一致（大致对应即可）。只回 JSON：{"clear":true/false,"consistent":true/false,"advice":"一句话初审意见"}`,
              },
              ...images.map((url) => ({ type: "image_url", image_url: { url } })),
            ],
          },
        ],
        temperature: 0,
        max_tokens: 200,
      }),
      signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) throw new Error(`vision ${res.status}`);
    const data = (await res.json().catch(() => null)) as { choices?: Array<{ message?: { content?: unknown } }> } | null;
    const content = data?.choices?.[0]?.message?.content;
    if (typeof content !== "string") throw new Error("vision-empty");
    const m = content.match(/\{[\s\S]*\}/);
    if (!m) throw new Error("vision-parse");
    const parsed = JSON.parse(m[0]) as { clear?: unknown; consistent?: unknown; advice?: unknown };
    clear = parsed.clear === true;
    consistent = parsed.consistent === true;
    advice = typeof parsed.advice === "string" ? parsed.advice.slice(0, 160) : "";
  } catch {
    return NextResponse.json({ available: false, clear: false, consistent: false, advice: "AI 初审调用失败，请人工审核", statutoryHigh, autoApproved: false });
  }

  // 自动通过护栏：管理员授权 + 非法定高危 + 清晰且一致三条件同时满足（确定性代码裁决，不依赖模型单边）
  let autoApproved = false;
  if (body.autoApprove === true && !statutoryHigh && clear && consistent) {
    const current = Array.isArray(t.verification_certificates) ? (t.verification_certificates as unknown[]) : [];
    const marker = `ADMIN_APPROVED:${new Date().toISOString().slice(0, 10)}`;
    const { error } = await svc
      .from("profiles")
      .update({ skills_gate: "OPEN", verification_certificates: [...current, marker] })
      .eq("id", profileId);
    if (!error) {
      autoApproved = true;
      // 批11：AI 自动通过与人工通过同路径——同步供给池行
      const { syncProviderCategoriesForUser } = await import("@/lib/provider/supply-sync");
      await syncProviderCategoriesForUser(profileId);
      await svc.from("notifications").insert({
        user_id: profileId,
        title: "高敏技能资质已开通",
        content: "管理员已审核通过您的高敏技能证照，现可接对应高敏订单。",
        type: "cert_review",
        link_url: "/workspace/skills",
        metadata: { category: "order" },
      }).then(() => {}, () => {});
    }
  }

  // 批19A AI 留痕（证照视觉初审；自动通过计入采纳）
  try {
    const { logAiAction } = await import("@/lib/ai/action-log");
    await logAiAction(svc, {
      actionType: "cert_ai_check",
      actorUserId: user.id,
      status: "ok",
      adopted: autoApproved,
      metadata: { clear, consistent, statutoryHigh, autoApproved, targetProfileId: profileId },
    });
  } catch {
    /* 留痕失败不阻断 */
  }

  return NextResponse.json({
    available: true,
    clear,
    consistent,
    advice: advice || (clear && consistent ? "图片清晰且工种一致" : "建议人工复核图片细节"),
    statutoryHigh,
    autoApproved,
  });
});
