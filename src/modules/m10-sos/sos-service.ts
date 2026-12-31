// M10: SOS 与安全应急
// 五步触发链：①冻结订单→②推送安全值班→③共享位置→④报警指引→⑤暂停接单

import { getServiceClient } from '@/lib/supabase-client'
import { appendEvidence } from '@/modules/m11-evidence-log/evidence-chain'
import { pauseOrResumeContract } from '@/lib/remote/service'
import { resolveProxyPayEligibility } from '@/lib/household/proxy-pay'
import { selectPayerAdminIds } from '@/lib/household/core'
import { resolveHouseholdMemberIds } from '@/lib/settlement/batch20'

interface SOSInput {
  userId: string
  protocolId: string
  latitude: number
  longitude: number
  /** 批15 静默 SOS：长按隐蔽触发仍全链通知亲友/值班，前端界面保持平静 */
  silent?: boolean
  /** 第1A刀：路由侧按 demands.matched_provider_id 解析的真实接单人（缺席时服务内兜底解析） */
  providerId?: string | null
  /** 第1A刀：路由侧已知关联合同时显式传入（缺席时按 demands→contracts 反查） */
  contractId?: string | null
}

interface SOSResult {
  success: boolean
  frozenAt: string
  contactsFound: number
  smsDelivered: boolean
  sharePath: string | null
  /** 第1A刀：真实接单人是否已双表停单（无接单人时 false，安全跳过） */
  providerSuspended: boolean
  /** 第1A刀：HELD 合同是否已经安灯 RPC 资金冻结（幂等：已暂停/非 HELD 为 false） */
  contractFrozen: boolean
  /** 第1A刀：已同步告警的户主/代付管理员人数（已去重并排除管理员已通知者） */
  householdAlerted: number
}

type SosSvc = ReturnType<typeof getServiceClient>

interface SosContractLite {
  id: string
  provider_id?: string | null
  customer_id?: string | null
  account_group_id?: string | null
  fund_status?: string | null
  paused_at?: string | null
}

interface SosOrderContext {
  demandId: string | null
  demanderId: string | null
  matchedProviderId: string | null
  accountGroupId: string | null
  contract: SosContractLite | null
}

/** SOS 告警统一文案（管理员与家庭告警同源，不额外携带敏感信息）。 */
function sosAlertMessage(input: SOSInput): string {
  return `[M10] SOS: user ${input.userId} triggered alert on protocol ${input.protocolId} at (${input.latitude}, ${input.longitude})`
}

/** 告警收件人去重（保序，跳过空值）。 */
export function dedupeSosAlertUserIds(ids: Iterable<string | null | undefined>): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const id of ids) {
    if (!id || seen.has(id)) continue
    seen.add(id)
    out.push(id)
  }
  return out
}

/**
 * 第1A刀订单上下文解析：protocol_id → demands（接单人/下单人/家庭组）→ contracts（资金态）。
 * 全部 best-effort：任一查不到回 null 面，绝不阻断 SOS 落库报警（宪法 #10）。
 */
async function resolveSosOrderContext(svc: SosSvc, protocolId: string): Promise<SosOrderContext> {
  const empty: SosOrderContext = {
    demandId: null, demanderId: null, matchedProviderId: null, accountGroupId: null, contract: null,
  }
  try {
    const { data: dem } = await svc
      .from('demands')
      .select('id, demander_id, matched_provider_id, account_group_id')
      .eq('protocol_id', protocolId)
      .maybeSingle()
    const d = dem as {
      id?: string | null; demander_id?: string | null; matched_provider_id?: string | null; account_group_id?: string | null
    } | null
    if (!d?.id) return empty
    let contract: SosContractLite | null = null
    try {
      const { data: ctr } = await svc
        .from('contracts')
        .select('id, provider_id, customer_id, account_group_id, fund_status, paused_at')
        .eq('demand_id', d.id)
        .maybeSingle()
      contract = ctr as SosContractLite | null
    } catch {
      contract = null
    }
    return {
      demandId: d.id,
      demanderId: d.demander_id ?? contract?.customer_id ?? null,
      matchedProviderId: d.matched_provider_id ?? null,
      accountGroupId: d.account_group_id ?? contract?.account_group_id ?? null,
      contract,
    }
  } catch {
    return empty
  }
}

export interface SosHouseholdAlertInput {
  accountGroupId: string | null
  demanderId: string | null
  actorId: string
  fundStatus?: string | null
}

/**
 * 第1A刀家庭告警收件人解析：户主（account_groups.owner_user_id，与 resolveProxyPayEligibility 同源）
 * + 代付管理员（selectPayerAdminIds 过滤 payer_admin），全体经 resolveHouseholdMemberIds 成员集校准，
 * 代付资格再经 resolveProxyPayEligibility 复核（SOS 场景按当前资金态放行状态门，仅校身份面）。
 * 排除下单人本人与触发人，去重保序。无家庭/无下单人时返回已确认的户主+代付人。
 */
export async function resolveSosHouseholdAlertIds(
  svc: SosSvc,
  input: SosHouseholdAlertInput,
): Promise<string[]> {
  const groupId = input.accountGroupId?.trim() ? input.accountGroupId.trim() : null
  if (!groupId) return []
  let members: Array<{ user_id: string; member_role: string }> = []
  try {
    const { data } = await svc.from('group_members').select('user_id, member_role').eq('group_id', groupId)
    members = (data ?? []) as Array<{ user_id: string; member_role: string }>
  } catch {
    members = []
  }
  let memberIds: string[] = []
  try {
    memberIds = await resolveHouseholdMemberIds(svc, groupId)
  } catch {
    memberIds = []
  }
  let ownerId: string | null = null
  try {
    const { data } = await svc.from('account_groups').select('owner_user_id').eq('id', groupId).maybeSingle()
    ownerId = (data as { owner_user_id?: string | null } | null)?.owner_user_id ?? null
  } catch {
    ownerId = null
  }
  const payerIds = selectPayerAdminIds(members, input.demanderId ?? '')
  const universe = new Set<string>([...memberIds, ...(ownerId ? [ownerId] : [])])
  const candidates = dedupeSosAlertUserIds([ownerId, ...payerIds]).filter(
    (id) => id !== input.actorId && id !== input.demanderId && (universe.size === 0 || universe.has(id)),
  )
  if (!input.demanderId) return candidates
  const fundStatus = input.fundStatus ?? 'HELD'
  const payableFundStatuses = [...new Set([fundStatus, 'HELD', 'PENDING', 'PENDING_HELD'])]
  const out: string[] = []
  for (const id of candidates) {
    try {
      const ev = await resolveProxyPayEligibility(svc, {
        actorId: id, customerId: input.demanderId, accountGroupId: groupId,
        fundStatus, payableFundStatuses,
      })
      if (ev.eligible || id === ownerId) out.push(id)
    } catch {
      out.push(id)
    }
  }
  return out
}

/** 家庭同步告警：复用管理员同一 notifications 通道，跳过已通知者防重复发送。返回实际告警的收件人。 */
export async function notifySosHouseholdAlerts(
  svc: SosSvc,
  input: SosHouseholdAlertInput & { message: string; alreadyNotified?: ReadonlySet<string> },
): Promise<string[]> {
  const ids = await resolveSosHouseholdAlertIds(svc, input)
  const fresh = ids.filter((id) => !(input.alreadyNotified?.has(id) ?? false))
  for (const id of fresh) {
    try {
      await svc.from('notifications').insert({
        user_id: id, title: 'SOS Alert', content: input.message, type: 'sos_alert',
      })
    } catch {
      /* 家庭告警失败不阻断 SOS 主链 */
    }
  }
  return fresh
}

const SMS_API_URL = process.env.SMS_API_URL ?? 'https://api.sms-service.com/send'
const PUSH_API_URL = process.env.PUSH_API_URL ?? 'https://api.push-service.com/push'

export async function triggerSOS(input: SOSInput): Promise<SOSResult> {
  const now = new Date().toISOString()
  const svc = getServiceClient()

  // ======== ① 冻结当前订单 ========
  await svc
    .from('protocols')
    .update({ status: 'disputed' })
    .eq('id', input.protocolId)

  // 第1A刀：解析真实订单上下文（接单人/合同/家庭组），全部 best-effort 不阻断报警
  const ctx = await resolveSosOrderContext(svc, input.protocolId)

  // ======== ① 同时记录证据 ========
  const evidence = await appendEvidence({
    protocolId: input.protocolId,
    eventType: 'sos',
    payload: {
      triggered_by: input.userId,
      latitude: input.latitude,
      longitude: input.longitude,
      timestamp: now,
    },
    capturedBy: input.userId,
  })

  // ======== ①b 第1A刀：HELD 合同安灯资金冻结（幂等：已暂停/非 HELD/无合同均不阻断） ========
  let contractFrozen = false
  const contractId = input.contractId ?? ctx.contract?.id ?? null
  const shouldFreeze = !!contractId && (
    !ctx.contract || (ctx.contract.fund_status === 'HELD' && !ctx.contract.paused_at)
  )
  if (shouldFreeze && contractId) {
    try {
      await pauseOrResumeContract(svc, contractId, input.userId, 'pause', {
        reason: `SOS求救触发资金冻结（协议 ${input.protocolId}）`,
      })
      contractFrozen = true
    } catch {
      /* 已暂停/非 HELD/RPC 缺席/非当事方：SOS 主链优先，冻结失败不阻断报警 */
      contractFrozen = false
    }
  }

  // ======== ② 推送平台安全值班 ========
  const adminIds = await notifySecurityTeam(input, 'ALERT_LEVEL_HIGH')

  // ======== ②b 第1A刀：同步告警户主与代付管理员（与管理员列表合并去重） ========
  let householdAlerted = 0
  try {
    const fresh = await notifySosHouseholdAlerts(svc, {
      accountGroupId: ctx.accountGroupId ?? ctx.contract?.account_group_id ?? null,
      demanderId: ctx.demanderId ?? ctx.contract?.customer_id ?? null,
      actorId: input.userId,
      fundStatus: ctx.contract?.fund_status ?? null,
      message: sosAlertMessage(input),
      alreadyNotified: new Set(adminIds),
    })
    householdAlerted = fresh.length
  } catch {
    householdAlerted = 0
  }

  // ======== ③ 向紧急联系人共享实时位置 ========
  const contactRes = await notifyEmergencyContact(input)

  // ======== ④ 获取真实接单人并暂停接单（matched_provider_id 优先，协议行兜底） ========
  let providerId: string | null = (
    input.providerId?.trim() ? input.providerId.trim() : null
  ) ?? ctx.matchedProviderId ?? ctx.contract?.provider_id ?? null
  if (!providerId) {
    const { data: protocol } = await svc
      .from('protocols')
      .select('provider_id, category')
      .eq('id', input.protocolId)
      .single()
    providerId = (protocol as { provider_id?: string | null } | null)?.provider_id ?? null
  }

  let providerSuspended = false
  if (providerId) {
    // 第 5 批双在线统一：SOS 暂停接单双写双表（供给池 + 档案），防 supply-sync 以档案 true 单边复活
    await svc
      .from('provider_categories')
      .update({ is_online: false })
      .eq('user_id', providerId)
    await svc
      .from('profiles')
      .update({ is_online: false })
      .eq('id', providerId)
    providerSuspended = true

    // 模块5：误触不误扣——SOS 不再自动扣服务方信用分；定责交管理员复核（evidence 已记 triggered_by）
    void evidence;
  }

  return {
    success: true,
    frozenAt: now,
    contactsFound: contactRes.found,
    smsDelivered: contactRes.delivered,
    sharePath: contactRes.sharePath,
    providerSuspended,
    contractFrozen,
    householdAlerted,
  }
}

async function notifySecurityTeam(input: SOSInput, level: string): Promise<string[]> {
  const message = sosAlertMessage(input)

  const { data: admins } = await getServiceClient()
    .from('profiles')
    .select('id, phone')
    .in('role', ['admin', 'ADMIN'])

  const notifiedIds: string[] = []
  if (admins && admins.length > 0) {
    for (const admin of admins) {
      await getServiceClient().from('notifications').insert({
        user_id: admin.id,
        title: 'SOS Alert',
        content: message,
        type: 'sos_alert',
      })
      notifiedIds.push(admin.id)
    }
  }

  const smsApiKey = process.env.SMS_API_KEY
  const pushApiKey = process.env.PUSH_API_KEY

  if (smsApiKey && admins && admins.length > 0) {
    const phones = admins.map((a: { phone: string | null }) => a.phone).filter(Boolean) as string[]
    for (const phone of phones) {
      try {
        await fetch(SMS_API_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${smsApiKey}` },
          body: JSON.stringify({ to: phone, text: message }),
        })
      } catch {
        // non-fatal
      }
    }
  }

  if (pushApiKey) {
    try {
      await fetch(PUSH_API_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${pushApiKey}` },
        body: JSON.stringify({
          title: 'SOS Alert',
          body: message,
          priority: level === 'ALERT_LEVEL_HIGH' ? 'high' : 'normal',
        }),
      })
    } catch {
      // non-fatal
    }
  }

  if (!smsApiKey && !pushApiKey) {
    console.log(`
[M10] SECURITY TEAM NOTIFICATION
  User: ${input.userId}
  Protocol: ${input.protocolId}
  Location: ${input.latitude}, ${input.longitude}
  Time: ${new Date().toISOString()}
  Level: ${level}
  Admins: ${admins?.length ?? 0}
  Channels: NONE (configure SMS_API_KEY or PUSH_API_KEY)
    `)
  }
  return notifiedIds
}

/** 统一短信发送（批15）：优先系统短信适配器（阿里云），回落旧 SMS_API_KEY 直连；均无则脱敏日志。返回是否真实递达。 */
export async function sendSmsBestEffort(phone: string, text: string): Promise<boolean> {
  try {
    const { buildAliyunSmsChannel, executeWithFallback } = await import('@/adapters/gateway/multi-channel-gateway')
    await executeWithFallback([buildAliyunSmsChannel()], { phone, title: 'SOS求助', content: text, code: '' }, 'sos:emergency')
    return true
  } catch {
    /* 适配器未配置/失败 → 回落直连 */
  }
  const smsApiKey = process.env.SMS_API_KEY
  if (smsApiKey) {
    try {
      const res = await fetch(SMS_API_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${smsApiKey}` },
        body: JSON.stringify({ to: phone, text }),
      })
      return res.ok
    } catch {
      return false
    }
  }
  return false
}

function maskPhone(phone: string): string {
  return phone.length >= 7 ? `${phone.slice(0, 3)}****${phone.slice(-2)}` : '***'
}

async function notifyEmergencyContact(
  input: SOSInput & { silent?: boolean },
): Promise<{ found: number; delivered: boolean; sharePath: string }> {
  const svc = getServiceClient()
  // 批15：亲友行程页链接（最新未过期 token 优先），拼进求助短信
  let sharePath = ''
  try {
    const { data: dem } = await svc.from('demands').select('id').eq('protocol_id', input.protocolId).maybeSingle()
    const demandId = (dem as { id?: string } | null)?.id
    if (demandId) {
      const { data: ctr } = await svc.from('contracts').select('id').eq('demand_id', demandId).maybeSingle()
      const contractId = (ctr as { id?: string } | null)?.id
      if (contractId) {
        const { data: shares } = await svc
          .from('safety_shares')
          .select('token, expires_at')
          .eq('contract_id', contractId)
          .gt('expires_at', new Date().toISOString())
          .order('created_at', { ascending: false })
          .limit(1)
        const token = ((shares ?? []) as Array<{ token: string }>)[0]?.token
        if (token) sharePath = `/safety/share/${token}`
      }
    }
  } catch {
    /* 行程页查找失败不阻断报警 */
  }

  const { data: profile } = await svc
    .from('profiles')
    .select('name')
    .eq('id', input.userId)
    .maybeSingle()
  const userName = (profile as { name?: string | null } | null)?.name ?? '用户'

  const locationLink = `https://maps.google.com/?q=${input.latitude},${input.longitude}`
  const message = `[OTO紧急求助] ${userName} 触发了SOS，最后位置 ${input.latitude},${input.longitude}，地图 ${locationLink}${sharePath ? `，行程守护 ${sharePath}` : ''}。请立即电话联系确认安全。`

  // 批15 修复：只读真实登记的紧急联系人（原回落"发给自己"已删除——找不到联系人即如实回报未通知，由前端给复制求助文卡片）
  const { data: emergencyContacts } = await svc
    .from('emergency_contacts')
    .select('name, phone')
    .eq('user_id', input.userId)
  const contacts = ((emergencyContacts ?? []) as Array<{ name: string; phone: string }>).filter((c) => c.phone)

  await appendEvidence({
    protocolId: input.protocolId,
    eventType: 'location_ping',
    payload: {
      action: 'emergency_location_share',
      silent: input.silent === true,
      latitude: input.latitude,
      longitude: input.longitude,
      contacts_found: contacts.length,
      share_path: sharePath || null,
    },
    capturedBy: input.userId,
  })

  if (contacts.length === 0) {
    console.log(`[M10] EMERGENCY CONTACTS NONE for user ${input.userId} (未设置紧急联系人，亲友通知未送达)`)
    return { found: 0, delivered: false, sharePath }
  }

  let delivered = false
  for (const contact of contacts) {
    const ok = await sendSmsBestEffort(contact.phone, message)
    if (ok) delivered = true
    else console.log(`[M10] EMERGENCY SMS not delivered to ${maskPhone(contact.phone)} (gateway not configured)`)
  }
  return { found: contacts.length, delivered, sharePath }
}

// 查询协议的安全状态
export async function getSOSStatus(protocolId: string): Promise<{
  sosTriggered: boolean
  protocolStatus: string
  providerSuspended: boolean
} | null> {
  const { data: protocol } = await getServiceClient()
    .from('protocols')
    .select('status, provider_id')
    .eq('id', protocolId)
    .single()

  if (!protocol) return null

  // 第1A刀：协议行 provider_id 恒空时以 demands.matched_provider_id 为真实接单人兜底
  let providerId: string | null = protocol.provider_id ?? null
  if (!providerId) {
    try {
      const { data: dem } = await getServiceClient()
        .from('demands')
        .select('matched_provider_id')
        .eq('protocol_id', protocolId)
        .maybeSingle()
      providerId = (dem as { matched_provider_id?: string | null } | null)?.matched_provider_id ?? null
    } catch {
      providerId = null
    }
  }

  let providerSuspended = false
  if (providerId) {
    const { data: pc } = await getServiceClient()
      .from('provider_categories')
      .select('is_online')
      .eq('user_id', providerId)
      .maybeSingle()
    providerSuspended = pc?.is_online === false
  }

  const { data: sosEv } = await getServiceClient()
    .from('evidence_log')
    .select('id')
    .eq('protocol_id', protocolId)
    .eq('event_type', 'sos')
    .maybeSingle()

  return {
    sosTriggered: !!sosEv,
    protocolStatus: protocol.status,
    providerSuspended,
  }
}
