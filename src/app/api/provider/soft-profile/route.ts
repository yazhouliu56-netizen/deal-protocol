import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { maskEvidencePii } from "@/base/ai/evidence-normalize";
import { loadProviderSoftProfilesMap } from "@/lib/matching/soft-profile-service";

/**
 * 服务者软画像自查（只读，登录者本人）：返回本人脱敏软口碑标签、摘要与响应可靠度，
 * 供接单界面透明展示“平台眼里我的口碑强项”；无画像时回中性默认值不报错。
 */
export const GET = withAuth(async (_req: Request, user) => {
  const map = await loadProviderSoftProfilesMap([user.id]).catch(() => new Map());
  const row = map.get(user.id);
  if (!row) {
    return NextResponse.json({
      softTags: [] as string[],
      aiSummary: null as string | null,
      responseReliability: 0.75,
      wave1SentCount: 0,
      wave1MatchedCount: 0,
      wave1DeclinedCount: 0,
      refreshedAt: null as string | null,
    });
  }
  return NextResponse.json({
    softTags: (row.soft_tags ?? []).slice(0, 6),
    aiSummary: row.ai_summary ? maskEvidencePii(row.ai_summary).slice(0, 140) : null,
    responseReliability: Number(row.response_reliability),
    wave1SentCount: row.wave1_sent_count,
    wave1MatchedCount: row.wave1_matched_count,
    wave1DeclinedCount: row.wave1_declined_count,
    refreshedAt: row.refreshed_at,
  });
});
