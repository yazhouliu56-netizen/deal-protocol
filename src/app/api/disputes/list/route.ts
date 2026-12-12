import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { listDisputesForUser } from "@/lib/dispute/unified";

/**
 * 13A 用户争议列表（统一读模型）：disputes 新表当事方争议为主源，
 * order_disputes 遗留行只读兼容合并（source=legacy）。
 */
export const GET = withAuth(async (_request: Request, user) => {
  try {
    const supabase = getServiceClient();
    const disputes = await listDisputesForUser(supabase, user.id);
    return NextResponse.json(disputes);
  } catch (err) {
    return NextResponse.json(
      { error: (err instanceof Error ? err.message : String(err)) || "查询维权列表失败" },
      { status: 500 },
    );
  }
});
