import { NextResponse } from "next/server";
import { resolveOptionalUser } from "@/lib/concierge/server";
import { buildGuestIdeas, loadUserConciergeIdeas } from "@/lib/concierge/proactive-service";

export const runtime = "nodejs";

/**
 * 主动灵感接口（第 3 切片）：游客走 starter 跨品类灵感，登录用户走个性化聚合。
 * 全部卡片为脱敏文本 + 建议草稿，绝不含门牌/联系方式/证件信息。
 */
export async function GET() {
  try {
    const userId = await resolveOptionalUser();
    const ideas = userId ? await loadUserConciergeIdeas(userId).catch(() => buildGuestIdeas()) : buildGuestIdeas();
    return NextResponse.json({ ideas, loggedIn: !!userId });
  } catch {
    return NextResponse.json({ ideas: buildGuestIdeas(), loggedIn: false });
  }
}
