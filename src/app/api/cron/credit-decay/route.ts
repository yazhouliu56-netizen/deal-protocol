// CRON: 信用衰减批量处理
// 设计方案§5.6: 30天冻结/90天衰减2%
// 建议通过 Vercel CRON / GitHub Actions 定时调用

import { NextResponse } from 'next/server'
import { applyBulkCreditDecay } from '@/modules/m07-credit/credit-engine'
import { trackMetric } from '@/lib/track-metric'

export async function GET(request: Request) {
  // Phase0 F-02：与其余 cron 一致的 CRON_SECRET 自证节拍（Bearer 密钥），
  // 无密钥/错密钥一律 401，杜绝任意人反复触发全员信用衰减。
  const cronSecret = process.env.CRON_SECRET;
  const authHeader = request.headers.get("authorization");
  if (!cronSecret || authHeader !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
  }
  try {
    const result = await applyBulkCreditDecay()

    trackMetric('credit.decay_processed', result.processed)
    trackMetric('credit.decay_applied', result.decayed)

    return NextResponse.json({
      success: true,
      ...result,
      message: `Processed ${result.processed} users, applied decay to ${result.decayed}`,
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return NextResponse.json({ success: false, error: message }, { status: 500 })
  }
}
