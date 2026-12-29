import React from "react"
import { notFound, redirect } from "next/navigation"
import { getRouteClient } from "@/lib/supabase-route-client"
import { auth } from "@/lib/auth"
import AcceptanceCard from "./AcceptanceCard"
import GuardStrip from "@/components/guard/GuardStrip"
import ConfirmArrivalButton from "./ConfirmArrivalButton"

/** 服务进行中四态才挂守护条（OPEN/完工/取消不扰；ADR-0022 下单人侧）。 */
const GUARD_ACTIVE_STATUSES = ["ASSIGNED", "DEPARTED", "ARRIVED", "STARTED"]

export const dynamic = "force-dynamic"

interface PageProps {
  params: Promise<{ id: string }>
}

export default async function DemandAcceptancePage({ params }: PageProps) {
  const { id } = await params

  const session = await auth()
  const userId = session?.user?.id
  if (!userId) {
    notFound()
  }

  // Step3b：用户态 client + 代码层三别名属主校验（RLS demands_select 同步放行）。
  const supabase = await getRouteClient()
  const { data: demand, error } = await supabase
    .from("demands")
    .select("id, title, price, status, released_at, demander_id, client_id, customer_id, matched_provider_id, arrival_confirmed_at")
    .eq("id", id)
    .single()

  if (error || !demand) {
    notFound()
  }

  const isOwner =
    demand.demander_id === userId || demand.client_id === userId || demand.customer_id === userId
  if (!isOwner) {
    notFound()
  }

  // P2 退役 demands 放款：查孪生合同，有则验收卡只展示合同验收指引，不再调放款。
  const { data: sibling } = await supabase
    .from("contracts")
    .select("id")
    .eq("demand_id", id)
    .limit(1)
  const hasContract = (sibling ?? []).length > 0

  // 4B 分叉合并：已有关联正式合同的需求平滑衔接至统一合同页（旧验收卡仅服务未成单需求）。
  const contractId = (sibling ?? [])[0]?.id as string | undefined
  if (contractId) redirect(`/workspace/contracts/${contractId}`)

  return (
    <div className="min-h-screen bg-zinc-50 pb-24 text-zinc-900">
      {/* Batch⑤-5：深黑顶栏→Duo 白底（验收语义零动） */}
      <header className="bg-white/90 backdrop-blur-xl border-b-2 border-[var(--color-duo-swan)] text-[var(--color-duo-eel)] p-4 sticky top-0 z-50 shadow-sm">
        <span className="text-sm font-medium">订单验收 · {demand.id.slice(0, 8)}...</span>
      </header>
      <div className="max-w-md mx-auto p-4">
        <AcceptanceCard
          title={demand.title ?? "未命名需求"}
          price={demand.price}
          status={demand.status}
          releasedAt={demand.released_at}
          hasContract={hasContract}
        />
        {GUARD_ACTIVE_STATUSES.includes(demand.status) && (
          <div className="mt-4">
            <GuardStrip demandId={demand.id} />
          </div>
        )}
        {/* R-0928-08 双确认之第二票：师傅已到＋尚未确认才露 */}
        {demand.status === "ARRIVED" && demand.matched_provider_id && !demand.arrival_confirmed_at && (
          <div className="mt-4">
            <ConfirmArrivalButton demandId={demand.id} />
          </div>
        )}
      </div>
    </div>
  )
}
