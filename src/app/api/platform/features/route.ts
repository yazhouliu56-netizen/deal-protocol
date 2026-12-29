import { NextResponse } from "next/server"
import { getPlatformFeatures } from "@/lib/platform/get-platform-features"

// 公开只读下发：仅 features 开关（脱敏归一后），绝不返回费率/风控等后台配置；
// 进程缓存短 TTL 之上再给 30s HTTP 缓存，开关变更约 1 分钟内全站生效。
export async function GET() {
  const features = await getPlatformFeatures()
  return NextResponse.json(
    { features },
    { headers: { "Cache-Control": "public, max-age=30, s-maxage=30, stale-while-revalidate=60" } },
  )
}
