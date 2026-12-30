import { redirect } from "next/navigation"
import { getServiceClient } from "@/lib/supabase-client"

export const dynamic = "force-dynamic"

interface PageProps {
  params: Promise<{ id: string }>
}

/**
 * 退役孤儿旧页：/provider/orders/[id] 曾为与主工作台双轨的旧履约页
 * （无法从站内到达、凭证口径与主台分裂）。现按 demand 查合同后
 * 直达统一合同工作台；无合同回服务者工作台（与同域三页重定向同口径）。
 */
export default async function OrderDetailPage({ params }: PageProps) {
  const { id } = await params
  const svc = getServiceClient()
  const { data: ctr } = await svc
    .from("contracts")
    .select("id")
    .eq("demand_id", id)
    .maybeSingle()
  if (ctr?.id) {
    redirect(`/workspace/contracts/${ctr.id}`)
  }
  redirect("/workspace?view=provider")
}
