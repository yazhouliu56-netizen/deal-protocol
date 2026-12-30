import { NextResponse } from "next/server"
import { withAuth } from "@/lib/api-auth"
import { getServiceClient } from "@/lib/supabase-client"
import { isAdminProfile } from "@/lib/role";
import { shapeContractDispute, shapeLegacyDispute, titleMapsForContracts } from "@/lib/dispute/unified";

/**
 * 13A 管理争议列表：disputes 新表为主源（合同争议全量可见），
 * order_disputes 遗留行只读兼容合并（source=legacy 标记，不可再经新裁决路径处置）。
 * 返回 { items } 统一形状；旧字段 demand_title/demand_price/order_id 保留兼容页面存量读取。
 */
export const GET = withAuth(async (req, user) => {
  const svc = getServiceClient()

  const { data: profile } = await svc
    .from("profiles")
    .select("role, roles")
    .eq("id", user.id)
    .single()

  if (!isAdminProfile(profile)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 })
  }

  const [newRes, legacyRes] = await Promise.all([
    svc.from("disputes").select("*").order("created_at", { ascending: false }).limit(200),
    svc.from("order_disputes").select("id, order_id, initiator_id, reason, evidence_urls, status, created_at").order("created_at", { ascending: false }).limit(200),
  ])

  const newRows = (newRes.data ?? []) as Array<Record<string, unknown>>
  const titles = await titleMapsForContracts(
    svc,
    newRows.map((r) => String(r.contract_id)).filter(Boolean),
  )
  const items = newRows.map((r) => {
    const meta = titles.get(String(r.contract_id))
    const shaped = shapeContractDispute(r, meta?.title ?? null, meta?.customerId ?? null, meta?.providerId ?? null, meta?.demandId ?? null)
    return {
      ...shaped,
      order_id: shaped.demandId,
      demand_title: shaped.title,
      demand_price: null as number | null,
      created_at: shaped.createdAt,
      initiator_id: shaped.initiatorId,
    }
  })

  const legacyRows = (legacyRes.data ?? []) as Array<Record<string, unknown>>
  const legacyDemandIds = legacyRows.map((r) => String(r.order_id)).filter(Boolean)
  const legacyMeta = new Map<string, { title: string | null; price: number | null }>()
  if (legacyDemandIds.length > 0) {
    const { data: demands } = await svc.from("demands").select("id, title, price").in("id", legacyDemandIds)
    for (const d of (demands ?? []) as Array<{ id: string; title: string | null; price: number | null }>) {
      legacyMeta.set(d.id, { title: d.title ?? null, price: d.price ?? null })
    }
  }
  for (const r of legacyRows) {
    const meta = legacyMeta.get(String(r.order_id))
    const shaped = shapeLegacyDispute(r, meta?.title ?? null)
    items.push({
      ...shaped,
      order_id: shaped.demandId,
      demand_title: meta?.title ?? null,
      demand_price: meta?.price ?? null,
      created_at: shaped.createdAt,
      initiator_id: shaped.initiatorId,
    })
  }

  items.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
  return NextResponse.json({ items })
})
