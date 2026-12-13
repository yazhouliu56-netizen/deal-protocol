import { NextResponse } from "next/server"
import { withAuth } from "@/lib/api-auth"
import { getServiceClient } from "@/lib/supabase-client"

/**
 * 模块6：通知列表分页（?limit=&offset=，默认 50/0，上限 100）。
 * 铃铛「加载更多」按 offset 续拉，不再被硬限 50 条挡死历史。
 */
export const GET = withAuth(async (req, user) => {
  const supabase = getServiceClient()
  const sp = new URL(req.url).searchParams
  const rawLimit = Number(sp.get("limit") ?? "50")
  const rawOffset = Number(sp.get("offset") ?? "0")
  const limit = Number.isFinite(rawLimit) ? Math.min(100, Math.max(1, Math.floor(rawLimit))) : 50
  const offset = Number.isFinite(rawOffset) ? Math.max(0, Math.floor(rawOffset)) : 0

  const { data: notifications, error } = await supabase
    .from("notifications")
    .select("*")
    .eq("user_id", user.id)
    .order("created_at", { ascending: false })
    .range(offset, offset + limit - 1)

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 400 })
  }

  return NextResponse.json(notifications || [])
})
