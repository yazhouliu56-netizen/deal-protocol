import { NextResponse } from "next/server"
import { withAuth } from "@/lib/api-auth"
import { getRouteClient } from "@/lib/supabase-route-client"
import { getServiceClient } from "@/lib/supabase-client"
import { emitEvent } from "@/lib/event-bus"
import { scrubSensitiveText } from "@/lib/demand/public-area"
import { isAdminProfile } from "@/lib/role"

/** 详情白名单列：绝不包含 latitude/longitude/arrival 坐标、精确门牌与内部调度字段。 */
const DEMAND_PUBLIC_COLUMNS =
  "id, title, description, status, price, budget, demander_id, customer_id, matched_provider_id, provider_id, timeslot_start, timeslot_end, created_at, updated_at, topology_mode, provider_slots, target_provider_id, account_group_id, arrival_confirmed_at, assigned_at, fee_status"

const CONTRACT_PUBLIC_COLUMNS =
  "id, demand_id, customer_id, provider_id, amount, fund_status, negotiation_status, created_at, updated_at, account_group_id"

export const GET = withAuth(async (req, user, ...args) => {
  const { id } = await (args[0] as { params: Promise<{ id: string }> }).params
  const supabase = await getRouteClient()

  const { data: demand, error } = await supabase
    .from('demands')
    .select(DEMAND_PUBLIC_COLUMNS)
    .eq('id', id)
    .single()

  if (error || !demand) {
    return NextResponse.json({ error: "需求不存在" }, { status: 404 })
  }

  const isParty =
    demand.demander_id === user.id ||
    demand.customer_id === user.id ||
    demand.matched_provider_id === user.id ||
    demand.provider_id === user.id
  let isAdmin = false
  if (!isParty) {
    const { data: profile } = await getServiceClient().from("profiles").select("role, roles").eq("id", user.id).single()
    isAdmin = isAdminProfile(profile)
  }

  const [customerRes, contractsRes] = await Promise.all([
    supabase.from('profiles').select('id, name, credit_score').eq('id', demand.customer_id).single(),
    supabase.from('contracts').select(CONTRACT_PUBLIC_COLUMNS).eq('demand_id', id),
  ]);

  let contracts: Array<Record<string, unknown>> = [];
  if (contractsRes.data && contractsRes.data.length > 0) {
    const pIds = [...new Set(contractsRes.data.map((c: Record<string, unknown>) => c.provider_id as string))];
    const { data: providers } = await supabase
      .from('profiles')
      .select('id, name, credit_score')
      .in('id', pIds);

    const pmap = new Map((providers ?? []).map(p => [p.id, p]));
    contracts = contractsRes.data.map((c: Record<string, unknown>) => ({
      ...c,
      provider: pmap.get(c.provider_id as string)
        ? { id: pmap.get(c.provider_id as string)!.id, name: pmap.get(c.provider_id as string)!.name, creditScore: pmap.get(c.provider_id as string)!.credit_score }
        : null,
    }));
  }

  return NextResponse.json({
    demand: {
      ...(demand as Record<string, unknown>),
      // 标题/描述一律擦洗门牌与联系方式（当事方精确地址走 fulfill-address 受控读口）
      title: scrubSensitiveText(String((demand as { title?: string }).title ?? "")),
      description: demand.description ? scrubSensitiveText(String(demand.description)) : demand.description,
      customer: customerRes.data
        ? { id: customerRes.data.id, name: customerRes.data.name, creditScore: customerRes.data.credit_score }
        : null,
      contracts,
      viewerParty: isParty || isAdmin,
    },
  })
})

export const PATCH = withAuth(async (req, user, ...args) => {
  const { id } = await (args[0] as { params: Promise<{ id: string }> }).params
  const supabase = await getRouteClient()
  const body = await req.json()

  const { data: demand, error: findError } = await supabase
    .from('demands')
    .select(DEMAND_PUBLIC_COLUMNS)
    .eq('id', id)
    .single()

  if (findError || !demand) return NextResponse.json({ error: "需求不存在" }, { status: 404 })
  if (demand.demander_id !== user.id && demand.customer_id !== user.id) return NextResponse.json({ error: "无权操作" }, { status: 403 })

  const { data: updated, error: updateError } = await supabase
    .from('demands')
    .update({ status: body.status })
    .eq('id', id)
    .select("id, status")
    .single()

  if (updateError) throw updateError

  await emitEvent({ type: 'demand', id, action: body.status, userId: user.id })

  return NextResponse.json({ demand: updated })
})
