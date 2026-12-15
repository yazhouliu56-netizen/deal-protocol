import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { loadPublicTrustProfile } from "@/lib/trust/public-profile";

/**
 * 公开信任名片（登录态版，最小公开 DTO，PII 零泄漏）：
 * 派生逻辑收编于 src/lib/trust/public-profile.ts，与免登录公开页 /u/[id] 共用同一白名单口径。
 */
export const GET = withAuth(async (_req, user, ...rest: unknown[]) => {
  void user;
  const { id } = await (rest[0] as { params: Promise<{ id: string }> }).params;
  const dto = await loadPublicTrustProfile(getServiceClient(), id);
  if (!dto) {
    return NextResponse.json({ error: "用户不存在" }, { status: 404 });
  }
  return NextResponse.json({ trustProfile: dto });
});
