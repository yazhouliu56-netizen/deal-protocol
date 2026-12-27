import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { joinOrganizationByPromoCode, PartnerError } from "@/lib/partner/service";

/** 批20 扫推广码入团（新人经推广码绑定组织；退团后重入重置电子签约）。 */
export const POST = withAuth(async (req, user) => {
  const body = (await req.json().catch(() => ({}))) as { promoCode?: unknown };
  const promoCode = typeof body.promoCode === "string" ? body.promoCode : "";
  if (!promoCode) return NextResponse.json({ error: "请填写推广码", code: "PARTNER_PROMO_REQUIRED" }, { status: 400 });
  const svc = getServiceClient();
  try {
    const result = await joinOrganizationByPromoCode(svc, user.id, promoCode);
    return NextResponse.json({ org: result.org, role: result.role, alreadyMember: result.alreadyMember });
  } catch (e) {
    if (e instanceof PartnerError) return NextResponse.json({ error: e.message, code: e.code }, { status: e.status });
    return NextResponse.json({ error: "加入合作组织失败" }, { status: 500 });
  }
});
