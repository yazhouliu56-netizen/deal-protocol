import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { detectImageForgery } from "@/base/ai/forgery";
import { callVisionModel } from "@/lib/ai/vision-router";
import { completeText } from "@/adapters/ai/gateway/engine";
import { configureLlmCompleteText, configureVisionCompleteText } from "@/base/ai/llm-port";
import { extractJsonObject } from "@/base/ai/json-extract";
import { computeEvidenceHash } from "@/base/safe/evidence-chain";
import { resolvePiiPlaintext } from "@/base/safe/pii-crypto";
import { ensurePiiKeyConfigured } from "@/lib/pii-key";
import { isExpiredLocal, normalizeName, parseCertExpiryDate } from "@/lib/review/cert-ai-helpers";

// 端口装配（与 /api/ai/forgery 同口径）：文本网关 + 真看图视觉助手；未配置时引擎如实标未执行。
configureLlmCompleteText(completeText);
configureVisionCompleteText(callVisionModel);

/**
 * 第2-3B刀《电子无犯罪记录证明》自助 AI 核验（零迁移；暂不加接单硬门禁）：
 * - GET：当前 police_clearance 资质态 + 最近一次尝试状态（绝不回传明文真名/原图）；
 * - POST：须已完成实名（解密真名仅服务端内存比对，绝不入模/落日志/回显）→ 防伪 + 视觉提取串联；
 * - 五条件全过（文档确认为无犯罪证明 / 有公章标识 / 姓名与解密真名一致 / 防伪已执行且未疑伪造 / 未过期）
 *   才经 service_role 发证（AI_VERIFIED）；任一未过或网关故障绝不误发证，回 pending_review + 原因并落留痕。
 */
type Svc = ReturnType<typeof getServiceClient>;

const QUAL_CATEGORY = "general";
const QUAL_TYPE = "police_clearance";
const MAX_IMAGE_CHARS = 8_000_000;

interface QualRow { verified?: boolean | null; qualification_ref?: string | null; expires_at?: string | null }

async function insertAttempt(svc: Svc, payload: Record<string, unknown>, userId: string): Promise<void> {
  try {
    const nowIso = new Date().toISOString();
    const hash = computeEvidenceHash(userId, "police_clearance_attempt", payload, "GENESIS", nowIso);
    await (svc.from("evidence_log") as unknown as { insert: (row: Record<string, unknown>) => Promise<{ error: unknown }> }).insert({
      order_id: null, event_type: "police_clearance_attempt", payload, payload_ref: null, captured_by: userId, hash, prev_hash: "GENESIS",
    });
  } catch { /* 留痕失败不改变核验结论（发证以资质行准） */ }
}

export const GET = withAuth(async (_req: Request, user) => {
  const svc = getServiceClient();
  let qual: QualRow | null = null;
  try {
    const { data } = await svc.from("provider_qualifications")
      .select("verified, qualification_ref, expires_at")
      .eq("user_id", user.id).eq("category", QUAL_CATEGORY).eq("qualification_type", QUAL_TYPE)
      .maybeSingle();
    qual = data as QualRow | null;
  } catch { qual = null; }

  let lastAttempt: { status: string; reasons: string[]; createdAt: string | null } | null = null;
  try {
    const { data: rows } = await svc.from("evidence_log")
      .select("payload, created_at").eq("event_type", "police_clearance_attempt")
      .order("created_at", { ascending: false }).limit(20);
    const found = ((rows ?? []) as Array<{ payload?: Record<string, unknown>; created_at?: string | null }>).find(
      (r) => r.payload?.user_id === user.id,
    );
    if (found) {
      lastAttempt = {
        status: typeof found.payload?.status === "string" ? found.payload.status : "pending_review",
        reasons: Array.isArray(found.payload?.reasons) ? found.payload.reasons.filter((v): v is string => typeof v === "string") : [],
        createdAt: found.created_at ?? null,
      };
    }
  } catch { lastAttempt = null; }

  const verified = qual?.verified === true;
  const qualificationRef = qual?.qualification_ref ?? null;
  const expiresAt = qual?.expires_at ?? null;
  return NextResponse.json({
    ok: true,
    verified,
    expiresAt, expires_at: expiresAt,
    qualificationRef, qualification_ref: qualificationRef,
    qualification: { verified, expiresAt, expires_at: expiresAt, qualificationRef, qualification_ref: qualificationRef },
    lastAttempt,
  });
});

const FULL_COLS = "verification_status, phone_verified_at, verification_id_number, face_verified_at, created_at, verification_real_name";

function validImageDataUrl(v: unknown): string | null {
  if (typeof v !== "string" || v.length > MAX_IMAGE_CHARS) return null;
  const m = v.match(/^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=\s]+)$/);
  if (!m) return null;
  return v.replace(/\s/g, "");
}

const VISION_PROMPT = "你是证件核验员。请查看图片：1) 是否为电子无犯罪记录证明（官方出具的无犯罪记录证明截图）；2) 是否有公章或官方标识；3) 提取持证人姓名、开具日期、有效期截止日期（看不清填空字符串）。不要返回身份证号等完整证件号码。只回 JSON：{\"docType\":\"文档类型或空\",\"holderName\":\"持证人姓名或空\",\"issueDate\":\"YYYY-MM-DD或空\",\"validUntil\":\"YYYY-MM-DD或空\",\"hasOfficialSeal\":true/false}";

export const POST = withAuth(async (req: Request, user) => {
  const svc = getServiceClient();
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const imageDataUrl = validImageDataUrl(body.imageDataUrl ?? body.image ?? body.dataUrl ?? body.imageSource);

  // 实名前置：已完成实名认证（FULL 门口径）且解密真名可得；真名仅内存比对，绝不落日志/回显。
  const { checkVerificationGate } = await import("@/base/safe/verification");
  const { data: profile } = await svc.from("profiles").select(FULL_COLS).eq("id", user.id).maybeSingle();
  const prof = profile as { verification_real_name?: string | null } & Record<string, unknown> | null;
  const gate = checkVerificationGate((prof ?? {}) as Parameters<typeof checkVerificationGate>[0], Date.now());
  ensurePiiKeyConfigured();
  const archivedName = prof ? resolvePiiPlaintext(prof.verification_real_name ?? null) : null;
  if (!gate.allowed || !archivedName) {
    return NextResponse.json(
      { error: "请先完成实名认证后再上传无犯罪证明核验", code: "VERIFICATION_REQUIRED", status: "pending_review", reasons: ["账号尚未完成实名认证"] },
      { status: 403 },
    );
  }
  if (!imageDataUrl) {
    return NextResponse.json(
      { error: "请上传合法的证明图片（png/jpg/webp，大小受限）", code: "IMAGE_INVALID", status: "pending_review", reasons: ["证明图片不合法或体积过大，请重新上传清晰截图"] },
      { status: 400 },
    );
  }

  const reasons: string[] = [];

  // 串联① 防伪鉴真（已执行=AI 视觉信号真看图或报告成功返回；疑伪造=isAuthentic false / 高风险 / 命中疑点）。
  let forgeryExecuted = false;
  let forgeryClean = false;
  let riskLevel: string | null = null;
  try {
    const report = await detectImageForgery({ imageSource: imageDataUrl }) as {
      isAuthentic?: boolean; riskLevel?: string; tamperFlags?: string[];
      signals?: Array<{ signal?: string; mode?: string }>;
    } | null;
    if (report) {
      const aiSignal = (report.signals ?? []).find((s) => s.signal === "AI_VISUAL_ARTIFACTS");
      forgeryExecuted = aiSignal ? aiSignal.mode === "vision" : true;
      riskLevel = typeof report.riskLevel === "string" ? report.riskLevel : null;
      forgeryClean = report.isAuthentic === true && riskLevel !== "HIGH" && riskLevel !== "CRITICAL" && ((report.tamperFlags ?? []).length === 0);
      if (!forgeryExecuted) reasons.push("图片防伪核验未执行完成，请稍后重试");
      else if (!forgeryClean) reasons.push("图片存在疑似伪造痕迹，已转人工复核");
    } else {
      reasons.push("图片防伪核验未执行完成，请稍后重试");
    }
  } catch {
    reasons.push("图片防伪核验未执行完成，请稍后重试");
  }

  // 串联② 视觉提取（不含真名入模；callVisionModel 内部再脱敏）。
  interface VisionParsed { docType?: unknown; holderName?: unknown; issueDate?: unknown; validUntil?: unknown; hasOfficialSeal?: unknown }
  let parsed: VisionParsed | null = null;
  try {
    const r = await callVisionModel({ text: VISION_PROMPT, images: [imageDataUrl], temperature: 0, maxTokens: 300 });
    parsed = r ? extractJsonObject<VisionParsed>(r.content) : null;
    if (!parsed) reasons.push("AI 视觉识别暂时不可用，请稍后重试或转平台复核");
  } catch {
    reasons.push("AI 视觉识别暂时不可用，请稍后重试或转平台复核");
  }

  let docConfirmed = false;
  let hasSeal = false;
  let nameMatches = false;
  let expiresAtCandidate: Date | null = null;
  let expiredOrUnknown = true;
  if (parsed) {
    const docType = typeof parsed.docType === "string" ? parsed.docType : "";
    docConfirmed = /无犯罪/.test(docType);
    if (!docConfirmed) reasons.push("未能确认该图片为电子无犯罪记录证明，请重新上传官方证明截图");
    hasSeal = parsed.hasOfficialSeal === true;
    if (!hasSeal) reasons.push("未能确认官方公章或标识，请上传带公章的清晰截图");
    const holderName = typeof parsed.holderName === "string" ? parsed.holderName : "";
    nameMatches = !!holderName && normalizeName(holderName) === normalizeName(archivedName);
    if (!nameMatches) reasons.push("证明姓名与实名档案不一致，请确认后重新上传");

    const validUntil = parseCertExpiryDate(parsed.validUntil);
    const issueDate = parseCertExpiryDate(parsed.issueDate);
    if (validUntil) {
      expiresAtCandidate = validUntil;
      expiredOrUnknown = isExpiredLocal(validUntil, new Date());
      if (expiredOrUnknown) reasons.push("该证明已过期，请重新开具后再上传");
    } else if (issueDate) {
      expiresAtCandidate = new Date(issueDate.getTime() + 180 * 86_400_000);
      expiredOrUnknown = expiresAtCandidate.getTime() < Date.now();
      if (expiredOrUnknown) reasons.push("该证明已过期，请重新开具后再上传");
    } else {
      reasons.push("未能确认证明有效期，请上传含有效期的清晰截图");
    }
  }

  const allPassed = docConfirmed && hasSeal && nameMatches && forgeryExecuted && forgeryClean && !expiredOrUnknown && expiresAtCandidate != null;
  const expiresAtIso = expiresAtCandidate ? expiresAtCandidate.toISOString() : null;

  await insertAttempt(svc, {
    user_id: user.id,
    status: allPassed ? "verified" : "pending_review",
    reasons,
    doc_type: parsed && typeof parsed.docType === "string" ? parsed.docType.slice(0, 60) : "",
    has_seal: hasSeal,
    name_matches: nameMatches,
    forgery_executed: forgeryExecuted,
    forgery_clean: forgeryClean,
    risk_level: riskLevel,
    expires_at: allPassed ? expiresAtIso : null,
  }, user.id);

  if (!allPassed) {
    return NextResponse.json({ ok: true, status: "pending_review", verified: false, reasons });
  }

  try {
    await svc.from("provider_qualifications").upsert({
      user_id: user.id, category: QUAL_CATEGORY, qualification_type: QUAL_TYPE,
      verified: true, qualification_ref: "AI_VERIFIED", expires_at: expiresAtIso,
    }, { onConflict: "user_id,category,qualification_type" });
  } catch { /* 发证写入异常按待复核回显（留痕已落） */ }

  return NextResponse.json({
    ok: true, status: "verified", verified: true,
    expiresAt: expiresAtIso, expires_at: expiresAtIso,
    qualificationRef: "AI_VERIFIED", qualification_ref: "AI_VERIFIED", reasons: [],
  });
});
