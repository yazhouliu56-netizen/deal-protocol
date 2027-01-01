import { NextResponse } from "next/server"
import { withAuth } from "@/lib/api-auth"
import { getServiceClient } from "@/lib/supabase-client"
import { encryptPII } from "@/base/safe/pii-crypto"
import { ensurePiiKeyConfigured } from "@/lib/pii-key"
import { verifyFaceLiveness, verifyThreeElements } from "@/base/platform/realname-verify"
import { checkRateLimit, rateLimitResponse } from "@/lib/rate-limit"
import { validateChineseId } from "@/lib/id-validator"
import { createHash } from "crypto"

/**
 * P2-b 只做实名（渐进式＋全自动，零人工审核）：
 * 姓名/身份证/人脸照可分次提交（缺一即 400 指名，不拦其它件）；
 * 件件过 vendor（缺 key 回落 Mock）；齐活即系统直批 approved（reviewed_by system）；
 * 硬失败判 rejected 可重提（pending 不再是死胡同）；approved 挡重复提交。
 * 身份证归一化 SHA-256 落 id_number_hash（R2 同证多号撞库键；密文随机 IV 不可比）。
 */
export const POST = withAuth(async (req, user) => {
  // 批11 防探测三要素：按用户频控（每小时 10 次），挡枚举姓名-证件-手机组合与烧 vendor 配额。
  const verifLim = checkRateLimit(`verification:submit:${user.id}`, { windowMs: 3_600_000, maxRequests: 10 })
  if (!verifLim.allowed) return rateLimitResponse(verifLim.resetAt)
  const { realName, idNumber, certificates, faceImageUrl } = await req.json()
  const svc = getServiceClient()

  const { data: profile, error: fetchError } = await svc
    .from("profiles")
    .select("verification_status, phone, phone_verified_at, verification_id_number, id_number_hash, face_image_url, face_verified_at")
    .eq("id", user.id)
    .single()

  if (fetchError || !profile) {
    const code = (fetchError as { code?: string } | null)?.code;
    if (code === "42703") {
      return NextResponse.json(
        { error: "实名升级迁移未应用，请联系管理员执行 20260926 收编迁移" },
        { status: 503 },
      )
    }
    return NextResponse.json({ error: "查询用户失败" }, { status: 500 })
  }
  const p = profile as {
    verification_status?: string;
    phone?: string | null;
    phone_verified_at?: string | null;
    verification_id_number?: string | null;
    id_number_hash?: string | null;
    face_image_url?: string | null;
    face_verified_at?: string | null;
  }

  if (p.verification_status === "approved") {
    return NextResponse.json(
      { error: "您已通过实名认证，无需重复提交" },
      { status: 400 },
    )
  }

  const updates: Record<string, unknown> = {
    verification_rejected_reason: null,
    verification_submitted_at: new Date().toISOString(),
  }
  const wantName = realName !== undefined && realName !== null && realName !== "";
  const wantId = idNumber !== undefined && idNumber !== null && idNumber !== "";
  const wantFace = faceImageUrl !== undefined && faceImageUrl !== null && faceImageUrl !== "";
  const wantCerts = certificates !== undefined && certificates !== null;
  if (!wantName && !wantId && !wantFace && !wantCerts) {
    return NextResponse.json({ error: "请至少提交一项资料（姓名/身份证/人脸/证书）" }, { status: 400 })
  }
  // 姓名与身份证成对（vendor 三要素缺一不可验）。
  if ((wantName || wantId) && !(wantName && wantId)) {
    return NextResponse.json({ error: "姓名与身份证号须成对提交" }, { status: 400 })
  }
  if (wantCerts && (!Array.isArray(certificates) || certificates.length === 0)) {
    return NextResponse.json({ error: "证书须为非空数组" }, { status: 400 })
  }

  // 第2-4A刀：身份证第17位派生性别仅服务端内存持有（male/female），随 profiles 更新写入 verified_gender；
  // 派生失败（本地校验码不符等）置空不阻断三要素主流程；绝不回传/落日志身份证原号。
  let derivedGender: "male" | "female" | null = null
  if (wantName && wantId) {
    // 批11 前置完整性检查：加密密钥缺失/不合规必须在调 vendor 与写库前显式拒绝（结构化配置错误，不留通用 500 黑盒）。
    if (!ensurePiiKeyConfigured()) {
      console.error(`[verification/submit] PII_ENCRYPTION_KEY missing or invalid; refusing to store PII for user ${user.id}`)
      return NextResponse.json(
        { error: "实名加密配置未完成，请联系管理员处理后重试", code: "PII_KEY_NOT_CONFIGURED" },
        { status: 503 },
      )
    }
    if (!p.phone) {
      return NextResponse.json({ error: "请先绑定手机号（三要素缺手机）" }, { status: 400 })
    }
    const v = await verifyThreeElements({
      realName: String(realName),
      idNumber: String(idNumber),
      phone: p.phone,
    })
    if (!v.ok) {
      await svc.from("profiles").update({
        verification_status: "rejected",
        verification_rejected_reason: `身份核验未通过：${v.reason ?? "信息不匹配"}`,
        verification_submitted_at: updates.verification_submitted_at,
      }).eq("id", user.id)
      return NextResponse.json({ error: `身份核验未通过：${v.reason ?? "信息不匹配"}，可核对后重提` }, { status: 400 })
    }
    const idNorm = String(idNumber).trim().toUpperCase();
    const idHash = createHash("sha256").update(idNorm).digest("hex");
    // R2 撞库：同证多号拒绝后绑（无人工列队；提示用原号）。
    const { findIdCollision } = await import("@/lib/gang-rules");
    const collision = await findIdCollision(svc, idHash, user.id);
    if (collision) {
      return NextResponse.json(
        { error: "该证件已绑定其他账号，请使用原账号登录后继续" },
        { status: 400 },
      )
    }
    // 批11：真名与身份证同规格 AES-256-GCM 密文落库（底座前置检查已过；兜底 catch 仍走受控错误码）。
    try {
      updates.verification_real_name = encryptPII(String(realName).trim());
      updates.verification_id_number = encryptPII(String(idNumber));
    } catch {
      console.error(`[verification/submit] PII encryption failed for user ${user.id}`)
      return NextResponse.json(
        { error: "实名加密配置未完成，请联系管理员处理后重试", code: "PII_KEY_NOT_CONFIGURED" },
        { status: 503 },
      )
    }
    // 性别内存派生：复用既有 validateChineseId（第17位奇=male/偶=female），原号不入日志/响应。
    try {
      const parsed = validateChineseId(String(idNumber).trim().toUpperCase())
      if (parsed.valid && parsed.parsed) derivedGender = parsed.parsed.gender
    } catch { derivedGender = null }
    // 模块1：提交时同步生成安全脱敏串（明文头尾掩码），状态读口只回显此列，绝不截取密文。
    const idPlain = String(idNumber).trim().toUpperCase();
    updates.verification_id_masked = `${idPlain.slice(0, 4)}********${idPlain.slice(-4)}`;
    updates.id_number_hash = idHash;
    if (derivedGender) updates.verified_gender = derivedGender;
  }
  if (wantFace) {
    const v = await verifyFaceLiveness({ imageRef: String(faceImageUrl) });
    if (!v.ok) {
      await svc.from("profiles").update({
        verification_status: "rejected",
        verification_rejected_reason: `人脸核验未通过：${v.reason ?? "请正对重拍"}`,
        verification_submitted_at: updates.verification_submitted_at,
      }).eq("id", user.id)
      return NextResponse.json({ error: `人脸核验未通过：${v.reason ?? "请正对重拍"}，可重拍重提` }, { status: 400 })
    }
    updates.face_image_url = String(faceImageUrl);
    updates.face_verified_at = new Date().toISOString();
  }
  if (wantCerts) {
    updates.verification_certificates = certificates;
  }

  // 齐活即系统直批（手机戳＋身份证件＋人脸件三齐；证书为加分项不进门）。
  const phoneOk = p.phone_verified_at != null;
  const idOk = (updates.verification_id_number ?? p.verification_id_number) != null;
  const faceOk = (updates.face_verified_at ?? p.face_verified_at) != null;
  updates.verification_status = phoneOk && idOk && faceOk ? "approved" : "pending";
  if (updates.verification_status === "approved") {
    // verification_reviewed_by 为 uuid 外键列：系统直批无审核人，记 NULL（写 "system" 会被 22P02 整单拒绝）
    updates.verification_reviewed_by = null;
    updates.verification_reviewed_at = new Date().toISOString();
  }

  let { error: updateError } = await svc
    .from("profiles")
    .update(updates)
    .eq("id", user.id)

  // 第2-4A刀列缺失降级：20270105 未应用时剔除 verified_gender 重试一次，绝不阻断实名主流程。
  // 真库缺列经 PostgREST 为 PGRST204（schema cache）而非裸 PG 42703，须双认；PGRST204 再限定信息含 verified_gender，防误吞其他列缺失。
  const upErrCode = (updateError as { code?: string } | null)?.code;
  const upErrMsg = String((updateError as { message?: string } | null)?.message ?? "");
  const missingVerifiedGender = upErrCode === "42703" || (upErrCode === "PGRST204" && upErrMsg.includes("verified_gender"));
  if (updateError && missingVerifiedGender && "verified_gender" in updates) {
    const retryUpdates = { ...updates }
    delete retryUpdates.verified_gender
    const retry = await svc.from("profiles").update(retryUpdates).eq("id", user.id)
    updateError = retry.error
    if (!updateError) return NextResponse.json({ success: true, status: updates.verification_status })
  }

  if (updateError) {
    const code = (updateError as { code?: string } | null)?.code;
    if (code === "42703") {
      return NextResponse.json(
        { error: "实名升级迁移未应用，请联系管理员执行 20260926 收编迁移" },
        { status: 503 },
      )
    }
    console.error("[verification/submit] update failed:", updateError.code, updateError.message);
    return NextResponse.json({ error: "提交失败，请稍后重试" }, { status: 500 })
  }

  return NextResponse.json({ success: true, status: updates.verification_status })
})
