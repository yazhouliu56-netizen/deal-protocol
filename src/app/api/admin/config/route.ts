import { NextResponse } from "next/server"
import { withAuth } from "@/lib/api-auth"
import { getServiceClient } from "@/lib/supabase-client"
import { getConfig, updateConfig } from "@/lib/platform/config"
import type { PlatformConfig } from "@/lib/platform/config"
import { PLATFORM_FEATURE_KEYS, normalizePlatformFeatures } from "@/lib/platform/features"

import { isAdminProfile } from "@/lib/role";
export const GET = withAuth(async (req, user) => {
  const svc = getServiceClient()
  const { data: profile } = await svc.from('profiles').select('role, roles').eq('id', user.id).single()
  if (!isAdminProfile(profile)) {
    return NextResponse.json({ error: '仅管理员可访问' }, { status: 403 })
  }

  const config = await getConfig()
  return NextResponse.json({ config })
})

export const PUT = withAuth(async (req, user) => {
  const svc = getServiceClient()
  const { data: profile } = await svc.from('profiles').select('role, roles').eq('id', user.id).single()
  if (!isAdminProfile(profile)) {
    return NextResponse.json({ error: '仅管理员可访问' }, { status: 403 })
  }

  let body: { config: PlatformConfig }
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: "无效的 JSON" }, { status: 400 })
  }

  const { config } = body
  if (!config) {
    return NextResponse.json({ error: "ȱ�� config �ֶ�" }, { status: 400 })
  }

  // P2：commissionTiers 退役为历史兼容字段，不再强制要求。
  if (!config.credit?.levels?.length) {
    return NextResponse.json({ error: "至少需要一个信用等级" }, { status: 400 })
  }
  if (config.fees.satisfactionHold < 0 || config.fees.satisfactionHold > 1) {
    return NextResponse.json({ error: "�����ݴ����������� 0-1 ֮��" }, { status: 400 })
  }
  // P0：新费率字段范围校验（缺失=老版本配置，跳过以兼容渐进升级）。
  const f = config.fees as Record<string, unknown>
  const num = (v: unknown) => typeof v === 'number' && Number.isFinite(v)
  if (f.commissionRate !== undefined && (!num(f.commissionRate) || (f.commissionRate as number) < 0 || (f.commissionRate as number) > 1)) {
    return NextResponse.json({ error: "commissionRate 须在 0-1 之间" }, { status: 400 })
  }
  // 批20 四维低佣策略校验：rates ∈ [0,0.5]，阈值/封顶 ≥0，账本份额 ∈ [0,1] 且和≡1（缺失键跳过兼容渐进升级）
  const cp = f.commissionPolicy as Record<string, unknown> | undefined
  if (cp !== undefined) {
    const rateKeys = ['onlineRate', 'functionalRate', 'experientialRate', 'hybridRate', 'midTierRate', 'midTierRateR3', 'largeTierRate', 'largeTierRateR3', 'repeatMidCapRate', 'repeatFloorRate', 'repeatFloorRateR3', 'directRate', 'highRiskUplift'] as const
    for (const k of rateKeys) {
      if (cp[k] !== undefined && (!num(cp[k]) || (cp[k] as number) < 0 || (cp[k] as number) > 0.5)) {
        return NextResponse.json({ error: `commissionPolicy.${k} 须在 0-0.5 之间` }, { status: 400 })
      }
    }
    const amountKeys = ['tier1ThresholdYuan', 'tier2ThresholdYuan', 'capYuanPerOrder', 'largeProjectThresholdYuan', 'largeProjectCapYuan', 'directCapYuan', 'highTicketThresholdYuan'] as const
    for (const k of amountKeys) {
      if (cp[k] !== undefined && (!num(cp[k]) || (cp[k] as number) < 0)) {
        return NextResponse.json({ error: `commissionPolicy.${k} 须 ≥0` }, { status: 400 })
      }
    }
    if (cp.highTicketExcessRateFactor !== undefined && (!num(cp.highTicketExcessRateFactor) || (cp.highTicketExcessRateFactor as number) < 0 || (cp.highTicketExcessRateFactor as number) > 1)) {
      return NextResponse.json({ error: "commissionPolicy.highTicketExcessRateFactor 须在 0-1 之间" }, { status: 400 })
    }
    const shareKeys = ['ledgerBaseShare', 'ledgerSupplyShare', 'ledgerDemandShare'] as const
    if (shareKeys.every((k) => cp[k] !== undefined)) {
      const shareSum = shareKeys.reduce((s, k) => s + (num(cp[k]) ? (cp[k] as number) : Number.NaN), 0)
      if (!Number.isFinite(shareSum) || shareKeys.some((k) => (cp[k] as number) < 0 || (cp[k] as number) > 1) || Math.abs(shareSum - 1) > 1e-9) {
        return NextResponse.json({ error: "commissionPolicy 账本份额须在 0-1 且和≡1" }, { status: 400 })
      }
    }
  }
  const shares = f.settlementShares as { key: string; pct: number }[] | undefined
  if (shares !== undefined) {
    const sum = shares.reduce((s, x) => s + (Number(x.pct) || 0), 0)
    if (Math.abs(sum - 100) > 1e-9) {
      return NextResponse.json({ error: `settlementShares 和必须≡100，收到 ${sum}` }, { status: 400 })
    }
  }
  const ch = f.channelRates as Record<string, number> | undefined
  if (ch !== undefined) {
    for (const k of ['wechat', 'alipay', 'stripe']) {
      if (!num(ch[k]) || ch[k] < 0 || ch[k] > 1) {
        return NextResponse.json({ error: `channelRates.${k} 须在 0-1 之间` }, { status: 400 })
      }
    }
  }
  const br = f.batchRelease as { minCount?: number; maxAgeDays?: number } | undefined
  if (br !== undefined) {
    if (!Number.isInteger(br.minCount) || (br.minCount as number) < 1) {
      return NextResponse.json({ error: "batchRelease.minCount 须为正整数" }, { status: 400 })
    }
    if (!Number.isInteger(br.maxAgeDays) || (br.maxAgeDays as number) < 1) {
      return NextResponse.json({ error: "batchRelease.maxAgeDays 须为正整数" }, { status: 400 })
    }
  }
  // 首月冷启动开关校验：已知键须为布尔（缺省跳过兼容渐进升级）；保存前归一脱敏
  const ft = (config as { features?: unknown }).features
  if (ft !== undefined) {
    if (typeof ft !== "object" || ft === null || Array.isArray(ft)) {
      return NextResponse.json({ error: "features 须为开关对象" }, { status: 400 })
    }
    const rec = ft as Record<string, unknown>
    for (const k of PLATFORM_FEATURE_KEYS) {
      if (rec[k] !== undefined && typeof rec[k] !== "boolean") {
        return NextResponse.json({ error: `features.${k} 须为布尔开关` }, { status: 400 })
      }
    }
    config.features = normalizePlatformFeatures(ft)
  }
  if (config.insurance.ratePerOrder < 0 || config.insurance.ratePerOrder > 1) {
    return NextResponse.json({ error: "保险费率必须在 0-1 之间" }, { status: 400 })
  }

  const pool = config.insurance.poolAllocation
  const total = pool.warranty + pool.customer + pool.provider + pool.sos
  if (Math.abs(total - 1) > 0.01) {
    return NextResponse.json({ error: "保险池分配比例之和必须为 1" }, { status: 400 })
  }

  await updateConfig(config)
  return NextResponse.json({ success: true, config })
})
