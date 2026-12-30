// M10: SOS 与安全应急
// 五步触发链：①冻结订单→②推送安全值班→③共享位置→④报警指引→⑤暂停接单

import { getServiceClient } from '@/lib/supabase-client'
import { appendEvidence } from '@/modules/m11-evidence-log/evidence-chain'

interface SOSInput {
  userId: string
  protocolId: string
  latitude: number
  longitude: number
  /** 批15 静默 SOS：长按隐蔽触发仍全链通知亲友/值班，前端界面保持平静 */
  silent?: boolean
}

interface SOSResult {
  success: boolean
  frozenAt: string
  contactsFound: number
  smsDelivered: boolean
  sharePath: string | null
}

const SMS_API_URL = process.env.SMS_API_URL ?? 'https://api.sms-service.com/send'
const PUSH_API_URL = process.env.PUSH_API_URL ?? 'https://api.push-service.com/push'

export async function triggerSOS(input: SOSInput): Promise<SOSResult> {
  const now = new Date().toISOString()

  // ======== ① 冻结当前订单 ========
  await getServiceClient()
    .from('protocols')
    .update({ status: 'disputed' })
    .eq('id', input.protocolId)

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

  // ======== ② 推送平台安全值班 ========
  await notifySecurityTeam(input, 'ALERT_LEVEL_HIGH')

  // ======== ③ 向紧急联系人共享实时位置 ========
  const contactRes = await notifyEmergencyContact(input)

  // ======== ④ 获取服务者信息，暂停接单 ========
  const { data: protocol } = await getServiceClient()
    .from('protocols')
    .select('provider_id, category')
    .eq('id', input.protocolId)
    .single()

  if (protocol?.provider_id) {
    // 第 5 批双在线统一：SOS 暂停接单双写双表（供给池 + 档案），防 supply-sync 以档案 true 单边复活
    await getServiceClient()
      .from('provider_categories')
      .update({ is_online: false })
      .eq('user_id', protocol.provider_id)
    await getServiceClient()
      .from('profiles')
      .update({ is_online: false })
      .eq('id', protocol.provider_id)

    // 模块5：误触不误扣——SOS 不再自动扣服务方信用分；定责交管理员复核（evidence 已记 triggered_by）
    void evidence;
  }

  return {
    success: true,
    frozenAt: now,
    contactsFound: contactRes.found,
    smsDelivered: contactRes.delivered,
    sharePath: contactRes.sharePath,
  }
}

async function notifySecurityTeam(input: SOSInput, level: string): Promise<void> {
  const message = `[M10] SOS: user ${input.userId} triggered alert on protocol ${input.protocolId} at (${input.latitude}, ${input.longitude})`

  const { data: admins } = await getServiceClient()
    .from('profiles')
    .select('id, phone')
    .in('role', ['admin', 'ADMIN'])

  if (admins && admins.length > 0) {
    for (const admin of admins) {
      await getServiceClient().from('notifications').insert({
        user_id: admin.id,
        title: 'SOS Alert',
        content: message,
        type: 'sos_alert',
      })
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

  let providerSuspended = false
  if (protocol.provider_id) {
    const { data: pc } = await getServiceClient()
      .from('provider_categories')
      .select('is_online')
      .eq('user_id', protocol.provider_id)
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
