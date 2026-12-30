import { NextResponse } from "next/server"
import { withAuth } from "@/lib/api-auth"
import { getServiceClient } from "@/lib/supabase-client"
import { appendEvidence } from "@/modules/m11-evidence-log/evidence-chain"
import { maskPhone } from "@/lib/privacy-guard"

import { isAdminProfile } from "@/lib/role";
export const GET = withAuth(async (req, user) => {
  const svc = getServiceClient()
  const { data: profile } = await svc.from('profiles').select('role, roles').eq('id', user.id).single()
  if (!isAdminProfile(profile)) {
    return NextResponse.json({ error: '仅管理员可访问' }, { status: 403 })
  }

  const [protocolsRes, qualsRes, skillsRes] = await Promise.all([
    svc.from('protocols')
      .select('id, demander_id, category, status, risk_tier, final_price, created_at')
      .eq('status', 'pending_confirm')
      .order('created_at', { ascending: false }),
    svc.from('provider_qualifications')
      .select('id, user_id, category, qualification_type, verified, created_at')
      .eq('verified', false)
      .order('created_at', { ascending: false }),
    // 13A：3A 技能预审高敏队列（CERT_REQUIRED 门禁中、尚未开通资质的用户）。
    svc.from('profiles')
      .select('id, name, phone, skills, skills_risk_tier, skills_gate, skills_audited_at, verification_certificates')
      .eq('skills_gate', 'CERT_REQUIRED')
      .order('skills_audited_at', { ascending: false }),
  ])

  const demanderIds = [...new Set([
    ...(protocolsRes.data ?? []).map(p => p.demander_id).filter(Boolean),
    ...(qualsRes.data ?? []).map(q => q.user_id).filter(Boolean),
  ])]

  const { data: demanders } = demanderIds.length > 0
    ? await svc.from('profiles').select('id, name, phone').in('id', demanderIds)
    : { data: [] }

  const userMap = new Map((demanders ?? []).map(u => [u.id, u]))

  const pendingProtocols = (protocolsRes.data ?? []).map(p => ({
    id: p.id,
    type: 'protocol',
    status: p.status,
    category: p.category,
    risk_tier: p.risk_tier,
    final_price: p.final_price,
    created_at: p.created_at,
    user: userMap.get(p.demander_id) ? { name: userMap.get(p.demander_id)!.name, phone: maskPhone(userMap.get(p.demander_id)!.phone) } : null,
  }))

  const pendingQualifications = (qualsRes.data ?? []).map(q => ({
    id: q.id,
    type: 'provider_qualification',
    status: 'pending',
    category: q.category,
    qualification_type: q.qualification_type,
    created_at: q.created_at,
    user: userMap.get(q.user_id) ? { name: userMap.get(q.user_id)!.name, phone: maskPhone(userMap.get(q.user_id)!.phone) } : null,
  }))

  // 模块7：从 verification_certificates 混合载荷提取可看图（实名页上传的 URL/dataUrl 字符串）
  // 与文字说明（{note} 对象/纯字符串），管理员鉴权后回缩略图源供灯箱放大——不再盲审。
  const extractCertMedia = (raw: unknown): { images: string[]; notes: string[] } => {
    const images: string[] = [];
    const notes: string[] = [];
    const items = Array.isArray(raw) ? raw : raw ? [raw] : [];
    for (const it of items) {
      if (typeof it === "string") {
        if (it.startsWith("http") || it.startsWith("data:image/")) images.push(it);
        else if (it.trim()) notes.push(it);
      } else if (it && typeof it === "object") {
        const o = it as Record<string, unknown>;
        const img = [o.image, o.url, o.dataUrl].find(
          (v): v is string => typeof v === "string" && (v.startsWith("http") || v.startsWith("data:image/")),
        );
        if (img) images.push(img);
        const note = typeof o.note === "string" ? o.note : typeof o.text === "string" ? o.text : "";
        if (note.trim()) notes.push(note.trim());
      }
    }
    return { images: images.slice(0, 6), notes: notes.slice(0, 3) };
  };

  const pendingSkillCerts = ((skillsRes.data ?? []) as Array<{
    id: string; name: string | null; phone: string | null; skills: string[] | null;
    skills_risk_tier: string | null; skills_audited_at: string | null; verification_certificates: unknown;
  }>).map((p) => {
    const media = extractCertMedia(p.verification_certificates);
    return {
      id: p.id,
      type: 'skill_cert',
      status: 'pending',
      category: '技能证照（高敏预审）',
      risk_tier: p.skills_risk_tier ?? undefined,
      skills: p.skills ?? [],
      hasCertificates: media.images.length > 0 || media.notes.length > 0,
      certImages: media.images,
      certNotes: media.notes,
      created_at: p.skills_audited_at ?? new Date().toISOString(),
      user: p.name ? { name: p.name, phone: maskPhone(p.phone) } : null,
    };
  })

  const allItems = [...pendingSkillCerts, ...pendingQualifications, ...pendingProtocols].sort(
    (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
  )

  return NextResponse.json({ items: allItems })
})

export const PATCH = withAuth(async (req, user) => {
  const svc = getServiceClient()
  const { data: profile } = await svc.from('profiles').select('role, roles').eq('id', user.id).single()
  if (!isAdminProfile(profile)) {
    return NextResponse.json({ error: '仅管理员可访问' }, { status: 403 })
  }

  const body = await req.json()
  const { itemId, itemType, action, reason } = body

  if (!itemId || !action || !['approve', 'reject'].includes(action)) {
    return NextResponse.json({ error: '参数无效' }, { status: 400 })
  }

  if (itemType === 'protocol') {
    if (action === 'approve') {
      const { error } = await svc.from('protocols')
        .update({ status: 'matching' })
        .eq('id', itemId)
      if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    } else {
      const { error } = await svc.from('protocols')
        .update({ status: 'cancelled' })
        .eq('id', itemId)
      if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    }

    await appendEvidence({
      protocolId: itemId,
      eventType: 'review_action',
      payload: { action, reason: reason ?? '', reviewed_by: user.id },
      capturedBy: user.id,
    })
  } else if (itemType === 'skill_cert') {
    // 13A 高敏技能证照开通/驳回：approve 写管理员通过标记并开门禁（assign 侧据 certificates 非空放行），
    // reject 必须填写理由；两种结果都向用户发送站内通知（真实落库）。
    const { data: target } = await svc.from('profiles')
      .select('id, verification_certificates')
      .eq('id', itemId)
      .maybeSingle()
    if (!target) return NextResponse.json({ error: '用户不存在' }, { status: 404 })
    if (action === 'reject' && !(typeof reason === 'string' && reason.trim())) {
      return NextResponse.json({ error: '驳回须填写理由' }, { status: 400 })
    }
    if (action === 'approve') {
      const current = Array.isArray((target as { verification_certificates?: unknown }).verification_certificates)
        ? ((target as { verification_certificates: unknown[] }).verification_certificates as unknown[])
        : []
      const marker = `ADMIN_APPROVED:${new Date().toISOString().slice(0, 10)}`
      const { error } = await svc.from('profiles')
        .update({
          skills_gate: 'OPEN',
          verification_certificates: [...current, marker],
        })
        .eq('id', itemId)
      if (error) return NextResponse.json({ error: error.message }, { status: 500 })
      // 批11：证照通过同步供给池（技能标签 → provider_categories），与预审保存同一同步点
      const { syncProviderCategoriesForUser } = await import("@/lib/provider/supply-sync");
      await syncProviderCategoriesForUser(itemId);
    }
    await svc.from('notifications').insert({
      user_id: itemId,
      title: action === 'approve' ? '高敏技能资质已开通' : '高敏技能资质审核未通过',
      content: action === 'approve'
        ? '管理员已审核通过您的高敏技能证照，现可接对应高敏订单。'
        : `管理员驳回了您的证照申请：${String(reason).slice(0, 200)}。请补充材料后重新提交。`,
      type: 'cert_review',
      // 模块7 深链：直达技能档案页
      link_url: '/workspace/skills',
      metadata: { category: 'order' },
    })
  } else if (itemType === 'provider_qualification') {
    if (action === 'approve') {
      const { error } = await svc.from('provider_qualifications')
        .update({ verified: true })
        .eq('id', itemId)
      if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    } else {
      const { error } = await svc.from('provider_qualifications')
        .delete()
        .eq('id', itemId)
      if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    }
  }

  return NextResponse.json({ success: true })
})
