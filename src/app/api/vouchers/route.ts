import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { listUsableVouchers } from "@/lib/membership/service";

/** 批19C 本人可用抵扣券列表（收银台选用源；服务端核销仍以 payments 账本为准）。 */
export const GET = withAuth(async (_req: Request, user) => {
  const vouchers = await listUsableVouchers(getServiceClient(), user.id).catch(() => []);
  return NextResponse.json({ vouchers });
});
