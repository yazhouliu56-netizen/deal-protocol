import { NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase-client";
import { getDemandFeedbackBalanceYuan, publicBoostSummary } from "@/lib/feedback/service";

/** 批21 助力公开摘要（凭 token 读：剩余/目标/到期/水位与暂停态；不含受益人账号标识）。 */
export async function GET(_req: Request, ctx: { params: Promise<{ token: string }> }) {
  const { token } = await ctx.params;
  const svc = getServiceClient();
  const { data } = await svc.from("demand_boost_sessions").select("*").eq("token", token).maybeSingle();
  if (!data) return NextResponse.json({ error: "助力链接已失效" }, { status: 404 });
  const balance = await getDemandFeedbackBalanceYuan(svc).catch(() => 0);
  return NextResponse.json(publicBoostSummary(data as Record<string, unknown>, balance));
}
