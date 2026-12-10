import { NextResponse } from "next/server";
import { expressTeamInterest } from "@/modules/m14-team-formation/team-formation";
import { withAuth } from "@/lib/api-auth";

/**
 * Phase0 F-02：加入意向必须登录，表达者身份恒取登录会话 id——
 * body 自报的 providerId 一律忽略（不一致也不采信），杜绝冒充他人表达。
 */
export const POST = withAuth(async (request: Request, user) => {
  try {
    const body = await request.json();
    const { requestId } = body as { requestId?: string };

    if (!requestId) {
      return NextResponse.json({ error: "缺少必要参数" }, { status: 400 });
    }

    const result = await expressTeamInterest(requestId, user.id);
    return NextResponse.json(result);
  } catch (err) {
    console.error("team interest error:", err);
    return NextResponse.json({ error: "加入团队失败" }, { status: 500 });
  }
});
