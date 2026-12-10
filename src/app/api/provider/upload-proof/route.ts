import { NextResponse } from 'next/server'
import { withAuth } from '@/lib/api-auth'
import { getRouteClient } from '@/lib/supabase-route-client'
import { hasAnyRole } from '@/lib/role'

export const POST = withAuth(async (req, user) => {
  if (!hasAnyRole(user, 'PROVIDER')) {
    return NextResponse.json({ error: '仅服务商可上传' }, { status: 403 })
  }

  const body = await req.json()
  const { contractId, imageData, description } = body

  if (!contractId || !imageData) {
    return NextResponse.json({ error: '缺少合同 ID 或图片数据' }, { status: 400 })
  }

  const svc = await getRouteClient()

  const { data: contract } = await svc
    .from('contracts')
    .select('id, provider_id, customer_id')
    .eq('id', contractId)
    .single()

  if (!contract) {
    return NextResponse.json({ error: '合同不存在' }, { status: 404 })
  }
  if (contract.provider_id !== user.id) {
    return NextResponse.json({ error: '你无权操作此合同' }, { status: 403 })
  }

  const timestamp = new Date().toISOString()
  // 3B H10 修复：真实 SHA-256（64 位 hex）替代旧 32 位小哈希冒充；
  // 哈希仍覆盖整图数据，但存证 payload 只存摘要与元信息，绝不塞整图。
  const imageHash = await sha256Hex(typeof imageData === 'string' ? imageData : JSON.stringify(imageData))
  const rawPayload = JSON.stringify({ contractId, imageHash, description, timestamp })
  const hash = await sha256Hex(rawPayload)

  const { data: prev } = await svc
    .from('evidence_log')
    .select('hash')
    .eq('order_id', contractId)
    .order('created_at', { ascending: false })
    .limit(1)

  const prevHash = prev?.[0]?.hash ?? null

  const { error: insertError } = await svc.from('evidence_log').insert({
    order_id: contractId,
    event_type: 'proof_upload',
    payload: {
      photoHash: hash,
      imageSha256: imageHash,
      imageBytes: typeof imageData === 'string' ? imageData.length : undefined,
      description,
      timestamp,
      uploadedBy: user.id,
    },
    hash,
    prev_hash: prevHash,
    captured_by: user.id,
  })

  if (insertError) {
    console.warn('Failed to insert evidence:', insertError.message)
    return NextResponse.json({ error: '存证写入失败' }, { status: 500 })
  }

  return NextResponse.json({
    success: true,
    hash,
    prevHash,
    timestamp,
  })
})

async function sha256Hex(data: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(data))
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('')
}
