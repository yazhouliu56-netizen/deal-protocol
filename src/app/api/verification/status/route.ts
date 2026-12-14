import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { resolvePiiPlaintext } from "@/base/safe/pii-crypto";
import { ensurePiiKeyConfigured } from "@/lib/pii-key";

/**
 * 实名进度读口（P2-b wizard 数据源）：手机戳＋身份证件＋人脸件＋终态。
 * 迁移未应用（42703）→ 503，调用方回落旧单表（部署偏斜期不断流）。
 */
export const GET = withAuth(async (_req, user) => {
  const svc = getServiceClient();
  const { data, error } = await svc
    .from("profiles")
    .select(
      "verification_status, verification_rejected_reason, phone_verified_at, verification_id_number, verification_id_masked, verification_real_name, verification_submitted_at, face_verified_at",
    )
    .eq("id", user.id)
    .single();
  if (error) {
    const code = (error as { code?: string }).code;
    if (code === "42703") {
      return NextResponse.json({ error: "migration-pending" }, { status: 503 });
    }
    return NextResponse.json({ error: "查询失败" }, { status: 500 });
  }
  const p = (data ?? {}) as {
    verification_status?: string;
    verification_rejected_reason?: string | null;
    phone_verified_at?: string | null;
    verification_id_number?: string | null;
    verification_id_masked?: string | null;
    verification_real_name?: string | null;
    verification_submitted_at?: string | null;
    face_verified_at?: string | null;
  };
  // 8A 脱敏回显：只回「姓+掩码」与提交时落库的脱敏证件串，绝不回明文、绝不截取密文末尾。
  // 批11：真名已密文落库——服务端先安全解码取姓（解码失败回 null，绝不拿密文首字充数）。
  ensurePiiKeyConfigured();
  const plainRealName = resolvePiiPlaintext(p.verification_real_name);
  const maskedName = plainRealName ? `${plainRealName.slice(0, 1)}**` : null;
  const maskedIdNumber = p.verification_id_masked ?? null;
  return NextResponse.json({
    status: p.verification_status ?? "unverified",
    rejectedReason: p.verification_rejected_reason ?? null,
    phoneDone: p.phone_verified_at != null,
    idDone: p.verification_id_number != null,
    faceDone: p.face_verified_at != null,
    maskedName,
    maskedIdNumber,
    submittedAt: p.verification_submitted_at ?? null,
  });
});
