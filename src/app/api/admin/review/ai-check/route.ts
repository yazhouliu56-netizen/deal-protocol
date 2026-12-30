import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { isAdminProfile } from "@/lib/role";
import { callVisionModel } from "@/lib/ai/vision-router";
import { extractJsonObject } from "@/base/ai/json-extract";
import { scrubPiiForModel } from "@/base/risk/pii-scrub";
import { resolvePiiPlaintext } from "@/base/safe/pii-crypto";
import { ensurePiiKeyConfigured } from "@/lib/pii-key";

/** 姓名本地比对归一：去空白与常见连接符后等值（仅服务端内存比对，绝不入模/落日志）。 */
function normalizeName(v: unknown): string {
  return typeof v === "string" ? v.replace(/[\s·・.]/g, "") : "";
}

/** 有效期解析：支持 YYYY-MM-DD / YYYY年M月D日 / YYYY/MM/DD；解析不到返回 null（视为未证实）。 */
function parseCertExpiryDate(raw: unknown): Date | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  const m = raw.match(/(\d{4})\D(\d{1,2})\D(\d{1,2})/);
  if (!m) return null;
  const y = Number(m[1]); const mo = Number(m[2]); const d = Number(m[3]);
  if (!Number.isFinite(y) || mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return Number.isFinite(dt.getTime()) ? dt : null;
}

function isExpiredLocal(expiry: Date | null, now = new Date()): boolean {
  if (!expiry) return false;
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return expiry.getTime() < today;
}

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
    .select("id, skills, skills_risk_tier, verification_certificates, verification_real_name")
    .eq("id", profileId)
    .maybeSingle();
  const t = target as {
    skills?: string[] | null; skills_risk_tier?: string | null; verification_certificates?: unknown;
    verification_real_name?: string | null;
  } | null;
  if (!t) return NextResponse.json({ error: "档案不存在" }, { status: 404 });

  const images = extractImages(t.verification_certificates);
  const skillsText = (t.skills ?? []).join("、");
  const statutoryHigh = STATUTORY_HIGH_RISK_RE.test(skillsText);
  const unavailableShape = {
    available: false, clear: false, consistent: false, nameMatches: false,
    certType: "", expiryDate: "", isExpired: false, statutoryHigh, autoApproved: false,
  };
  if (images.length === 0) {
    return NextResponse.json({ ...unavailableShape, advice: "无证书图片可初审，请人工审核" });
  }

  // 4B：本地解密档案真名仅供服务端比对（真名/完整证件号绝不入模、绝不落日志）
  ensurePiiKeyConfigured();
  const archivedName = resolvePiiPlaintext(t.verification_real_name ?? null);

  let clear = false;
  let consistent = false;
  let advice = "";
  let extractedName = "";
  let certType = "";
  let expiryDateRaw = "";
  let modelIsExpired = false;
  try {
    const r = await callVisionModel({
      text: `你是资质证书初审员。服务方申报技能：${skillsText || "（未填）"}。请判断图片：1) 是否清晰可辨认文字/印章；2) 证书工种/名称是否与申报技能一致（大致对应即可）；3) 提取持证人姓名、证件类型与有效期截止日期（看不清填空字符串）。不要返回身份证号等完整证件号码。只回 JSON：{"clear":true/false,"consistent":true/false,"extractedName":"持证人姓名或空","certType":"证件类型或空","expiryDate":"YYYY-MM-DD或空","isExpired":true/false,"advice":"一句话初审意见"}`,
      images,
      temperature: 0,
      maxTokens: 300,
    });
    if (!r) {
      return NextResponse.json({ ...unavailableShape, advice: "AI 视觉初审未配置，请人工审核" });
    }
    const parsed = extractJsonObject<{
      clear?: unknown; consistent?: unknown; advice?: unknown;
      extractedName?: unknown; certType?: unknown; expiryDate?: unknown; isExpired?: unknown;
    }>(r.content);
    if (!parsed) throw new Error("vision-parse");
    clear = parsed.clear === true;
    consistent = parsed.consistent === true;
    extractedName = typeof parsed.extractedName === "string" ? parsed.extractedName.trim().slice(0, 40) : "";
    certType = typeof parsed.certType === "string" ? parsed.certType.trim().slice(0, 60) : "";
    expiryDateRaw = typeof parsed.expiryDate === "string" ? parsed.expiryDate.trim().slice(0, 40) : "";
    modelIsExpired = parsed.isExpired === true;
    const modelAdvice = typeof parsed.advice === "string" ? parsed.advice.slice(0, 160) : "";
    // advice 出参脱敏：已知真名（档案+提取名）精确替换 + 规则脱敏，防回显泄名
    const known = [
      archivedName ? { value: archivedName, placeholder: "[已脱敏称谓]" } : null,
      extractedName ? { value: extractedName, placeholder: "[已脱敏称谓]" } : null,
    ].filter((x): x is { value: string; placeholder: string } => x !== null);
    advice = scrubPiiForModel(modelAdvice, known);
  } catch {
    return NextResponse.json({ ...unavailableShape, advice: "AI 初审调用失败，请人工审核" });
  }

  // 本地确定性核验：姓名与档案比对 + 有效期本地判读（模型 isExpired 仅作辅证）
  const nameMatches =
    !!archivedName && !!extractedName && normalizeName(archivedName) === normalizeName(extractedName);
  const expiryParsed = parseCertExpiryDate(expiryDateRaw);
  const expiryVerified = expiryParsed !== null;
  const isExpired = modelIsExpired || isExpiredLocal(expiryParsed);
  if (!nameMatches) {
    advice = "证件姓名与实名档案不一致，建议人工复核";
  } else if (isExpired) {
    advice = "证件已过期，建议人工复核";
  } else if (!expiryVerified) {
    advice = "未能确认证件有效期，建议人工复核";
  }

  // 自动通过护栏：管理员授权 + 非法定高危 + 清晰且一致 + 姓名本地比对通过 + 有效期已证实未过期（确定性代码裁决）
  let autoApproved = false;
  if (body.autoApprove === true && !statutoryHigh && clear && consistent && nameMatches && expiryVerified && !isExpired) {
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
      metadata: { clear, consistent, nameMatches, isExpired, statutoryHigh, autoApproved, targetProfileId: profileId },
    });
  } catch {
    /* 留痕失败不阻断 */
  }

  return NextResponse.json({
    available: true,
    clear,
    consistent,
    nameMatches,
    certType,
    expiryDate: expiryDateRaw,
    isExpired,
    advice: advice || (clear && consistent && nameMatches ? "图片清晰且工种一致" : "建议人工复核图片细节"),
    statutoryHigh,
    autoApproved,
  });
});
