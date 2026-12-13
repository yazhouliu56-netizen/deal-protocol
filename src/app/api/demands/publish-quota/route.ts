import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { computePublishQuota } from "@/lib/demand/publish-deposit";

/** 模块4 周免费发单额度只读核算（派生口径见 lib/demand/publish-deposit）。 */
export const GET = withAuth(async (_req, user) => {
  const svc = getServiceClient();
  const q = await computePublishQuota(svc, user.id);
  return NextResponse.json({ ...q, depositYuan: 1 });
});
