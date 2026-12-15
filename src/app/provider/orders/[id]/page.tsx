import React from "react"
import { notFound } from "next/navigation"
import { getRouteClient } from "@/lib/supabase-route-client"
import { auth } from "@/lib/auth"
import { getServiceClient } from "@/lib/supabase-client"
import { isAddressHidden } from "@/lib/safety/policy"
import { isBlockedEither } from "@/lib/safety/blocks"
import OrderFulfillmentClient from "./OrderFulfillmentClient"
import type { DemandDetail } from "./OrderFulfillmentClient"

export const dynamic = "force-dynamic"

interface PageProps {
  params: Promise<{ id: string }>
}

export default async function OrderDetailPage({ params }: PageProps) {
  const { id } = await params

  const session = await auth()
  // Step3a：用户态 client（携带登录 JWT），RLS 按 matched_provider_id 放行；
  // 旧 anon 无会话 client 在 RLS 下对 ASSIGNED 单必落空 → notFound。
  const supabase = await getRouteClient()

  const { data: demand, error } = await supabase
    .from("demands")
    .select("id, title, price, status, latitude, longitude")
    .eq("id", id)
    .single()

  if (error || !demand) {
    notFound()
  }

  const providerId = session?.user?.id ?? ""

  // 批15 物理防报复：结案满 24h / 拉黑后精确坐标与门牌一律不下发本页（地图回落市中心占位）
  let initial = demand as DemandDetail
  try {
    const svc = getServiceClient()
    const { data: ctr } = await svc
      .from("contracts")
      .select("customer_id, fund_status, dispute_status, settled_at, updated_at")
      .eq("demand_id", id)
      .maybeSingle()
    const c = ctr as { customer_id?: string | null; fund_status?: string | null; dispute_status?: string | null; settled_at?: string | null; updated_at?: string | null } | null
    if (c) {
      const blockedEither = c.customer_id ? await isBlockedEither(svc, providerId, String(c.customer_id)) : false
      const hidden = isAddressHidden({
        fundStatus: c.fund_status ?? null,
        settledAt: c.settled_at ?? c.updated_at ?? null,
        disputeStatus: c.dispute_status ?? null,
        blockedEither,
      })
      if (hidden) {
        initial = {
          ...(demand as DemandDetail),
          latitude: undefined as unknown as number,
          longitude: undefined as unknown as number,
          address: "出于隐私安全保护，精确门牌已自动隐藏",
        }
      }
    }
  } catch {
    /* 策略读取失败保持原下发（不阻断履约页） */
  }

  return (
    <OrderFulfillmentClient
      initialDemand={initial}
      providerId={providerId}
    />
  )
}
