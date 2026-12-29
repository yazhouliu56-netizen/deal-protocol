"use client"

import { useState, useEffect, useCallback } from "react"
import { useSession } from "@/components/SessionProvider"
import { toast } from "@/base/platform/toast";
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
} from "@/components/ui/card"
import type { PlatformConfig, CreditLevel } from "@/lib/platform/config"
import { DEFAULT_PLATFORM_FEATURES, PLATFORM_FEATURE_KEYS, PLATFORM_FEATURE_LABELS, normalizePlatformFeatures } from "@/lib/platform/features"
import type { CommissionPolicy } from "@/base/pricing/commission"

// 批20 四维低佣默认策略（与 base/pricing/commission DEFAULT_COMMISSION_POLICY 同步；client 占位用）
const EMPTY_CP: CommissionPolicy = {
  onlineRate: 0.08, functionalRate: 0.09, experientialRate: 0.1, hybridRate: 0.09,
  midTierRate: 0.065, midTierRateR3: 0.07, largeTierRate: 0.035, largeTierRateR3: 0.04,
  tier1ThresholdYuan: 500, tier2ThresholdYuan: 2000,
  capYuanPerOrder: 450, largeProjectThresholdYuan: 20000, largeProjectCapYuan: 3000,
  repeatMidCapRate: 0.075, repeatFloorRate: 0.05, repeatFloorRateR3: 0.07,
  directRate: 0.04, directCapYuan: 200,
  ledgerBaseShare: 0.5, ledgerSupplyShare: 0.25, ledgerDemandShare: 0.25,
}

import { isAdminRoleValue } from "@/lib/role";
// P0：初始态手写完整形状（不 runtime import 服务端 config 模块，防 service key 进浏览器包；
// 服务端返回后覆盖，此处仅首屏占位）。
const EMPTY_CONFIG: PlatformConfig = {
  fees: {
    commissionTiers: [],
    commissionRate: 0,
    commissionPolicy: EMPTY_CP,
    satisfactionHold: 0.15,
    channelRates: { wechat: 0.006, alipay: 0.006, stripe: 0.029 },
    withdrawBankFlat: 2,
    publishFee: { freePerDay: 3, unitPrice: 1 },
    cancelBenchmark: {
      tier1: { twoWheel: 35, fourWheel: 80, etaMin: 30 },
      tier2: { twoWheel: 30, fourWheel: 70, etaMin: 25 },
      tier3: { twoWheel: 25, fourWheel: 60, etaMin: 20 },
    },
    qualityGuardrails: { emotionMinPct: 0.03, emotionMaxPct: 0.15, singleItemMaxPct: 0.5, newDimFallback: 5 },
    settlementShares: [
      { key: 'base', pct: 85 },
      { key: 'attitude', pct: 5 },
      { key: 'appearance', pct: 5 },
      { key: 'restoration', pct: 5 },
    ],
    sunset: { netCompletedTrigger: 10000, targetCommissionRate: 0.05, announcedAt: null, status: 'pending' },
    batchRelease: { minCount: 10, maxAgeDays: 7 },
  },
  credit: { levels: [] },
  rules: { cancelThreshold: 3, cancelPenaltyCount: 5, cancelPenaltyCredit: 100, cancelPenaltyDays: 7 },
  insurance: { ratePerOrder: 0.01, poolAllocation: { warranty: 0.4, customer: 0.3, provider: 0.2, sos: 0.1 } },
  features: { ...DEFAULT_PLATFORM_FEATURES },
}

export default function AdminConfigPage() {
  const { user: session } = useSession()
  const [config, setConfig] = useState<PlatformConfig>(EMPTY_CONFIG)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!isAdminRoleValue(session?.role)) return
    ;(async () => {
      try {
        const res = await fetch("/api/admin/config")
        if (!res.ok) { toast("加载配置失败", "error"); return }
        const data = await res.json()
        setConfig({ ...data.config, features: normalizePlatformFeatures(data.config?.features) })
      } catch { toast("网络错误", "error") }
      finally { setLoading(false) }
    })()
  }, [session])

  const handleSave = useCallback(async () => {
    setSaving(true)
    try {
      const res = await fetch("/api/admin/config", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ config }),
      })
      if (!res.ok) {
        const d = await res.json()
        toast(d.error || "保存失败", "error")
        return
      }
      toast("配置已保存", "success")
    } catch { toast("网络错误", "error") }
    finally { setSaving(false) }
  }, [config])

  // ── 佣金阶梯已退役（P2）：扁平 commissionRate 为唯一佣金口径，sunset 翻转即改值 ──

  // ── 信用等级操作 ──
  const updateLevel = (i: number, field: keyof CreditLevel | "benefitsStr", value: string) => {
    const levels = [...config.credit.levels]
    const current = levels[i]!
    if (field === "benefitsStr") {
      levels[i] = { ...current, benefits: value.split(",").map(s => s.trim()).filter(Boolean) }
    } else if (field === "minScore") {
      levels[i] = { ...current, minScore: parseInt(value) || 0 }
    } else {
      levels[i] = { ...current, label: value }
    }
    setConfig({ ...config, credit: { ...config.credit, levels } })
  }

  return (
    <>
      <div className="mb-8 flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold">平台规则配置</h1>
          <p className="mt-1 text-muted-foreground">编辑平台级规则，修改后立即生效</p>
        </div>
        <Button onClick={handleSave} disabled={saving}>
          {saving ? "保存中..." : "保存配置"}
        </Button>
      </div>

      {loading ? (
        <p className="text-center text-muted-foreground">加载中...</p>
      ) : (
        <div className="space-y-6">
          {/* ── 佣金设置（P2：扁平费率唯一口径；阶梯引擎已退役） ── */}
          <Card>
            <CardHeader>
              <CardTitle>佣金设置</CardTitle>
              <CardDescription>订单总额百分比，当前 0（上线免费政策）；sunset 到期改此值即生效，需提前 30 天公示</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="flex items-end gap-3">
                <div className="w-32">
                  <label className="mb-1 block text-xs text-muted-foreground">佣金率 (%)</label>
                  <Input
                    type="number"
                    step="0.1"
                    value={(config.fees.commissionRate ?? 0) * 100}
                    onChange={e => setConfig({ ...config, fees: { ...config.fees, commissionRate: (parseFloat(e.target.value) || 0) / 100 } })}
                  />
                </div>
                <div className="text-xs text-muted-foreground pb-2">
                  sunset：净完单 {config.fees.sunset?.netCompletedTrigger ?? 10000} → {((config.fees.sunset?.targetCommissionRate ?? 0.05) * 100).toFixed(1)}%（{config.fees.sunset?.status ?? 'pending'}）
                </div>
              </div>

              {/* 批20 四维低佣：场景基础费率 + 金额边际阶梯 + 熟客平滑 + 单笔封顶（策略值服务端再钳进共识域） */}
              <div className="rounded-xl border bg-slate-50 p-3" data-testid="commission-policy-panel">
                <p className="text-sm font-bold">四维低佣抽佣策略（存在时优先于上方扁平佣金率）</p>
                <p className="mt-0.5 text-xs text-muted-foreground">成交结算时扣点，前置结账零加收；¥500/¥2,000 边际阶梯递减，常规封顶 ¥450、大工程封顶 ¥3,000，材料实票 0 抽佣。保存即全站生效。</p>
                <div className="mt-3 flex flex-wrap items-end gap-3">
                  {([
                    ["onlineRate", "纯线上低风险费率 (%)"],
                    ["functionalRate", "常规功能上门费率 (%)"],
                    ["experientialRate", "高保障复杂/情绪费率 (%)"],
                    ["hybridRate", "混合型费率 (%)"],
                    ["directRate", "自带直签托管费率 (%)"],
                  ] as const).map(([key, label]) => (
                    <div className="w-32" key={key}>
                      <label className="mb-1 block text-xs text-muted-foreground">{label}</label>
                      <Input
                        type="number"
                        step="0.1"
                        data-testid={`cp-${key}`}
                        value={((config.fees.commissionPolicy?.[key] ?? 0) * 100)}
                        onChange={e => setConfig({
                          ...config,
                          fees: {
                            ...config.fees,
                            commissionPolicy: {
                              ...EMPTY_CP,
                              ...(config.fees.commissionPolicy ?? {}),
                              [key]: (parseFloat(e.target.value) || 0) / 100,
                            },
                          },
                        })}
                      />
                    </div>
                  ))}
                </div>
                <div className="mt-3 flex flex-wrap items-end gap-3">
                  <div className="w-40">
                    <label className="mb-1 block text-xs text-muted-foreground">金额阶梯第一段上限 (¥)</label>
                    <Input type="number" data-testid="cp-threshold" value={config.fees.commissionPolicy?.tier1ThresholdYuan ?? 500}
                      onChange={e => setConfig({ ...config, fees: { ...config.fees, commissionPolicy: { ...EMPTY_CP, ...(config.fees.commissionPolicy ?? {}), tier1ThresholdYuan: parseFloat(e.target.value) || 0 } } })} />
                  </div>
                  <div className="w-40">
                    <label className="mb-1 block text-xs text-muted-foreground">金额阶梯第二段上限 (¥)</label>
                    <Input type="number" step="0.1" data-testid="cp-tier2-threshold" value={config.fees.commissionPolicy?.tier2ThresholdYuan ?? 2000}
                      onChange={e => setConfig({ ...config, fees: { ...config.fees, commissionPolicy: { ...EMPTY_CP, ...(config.fees.commissionPolicy ?? {}), tier2ThresholdYuan: parseFloat(e.target.value) || 0 } } })} />
                  </div>
                  <div className="w-40">
                    <label className="mb-1 block text-xs text-muted-foreground">常规单笔抽佣封顶 (¥)</label>
                    <Input type="number" data-testid="cp-cap" value={config.fees.commissionPolicy?.capYuanPerOrder ?? 450}
                      onChange={e => setConfig({ ...config, fees: { ...config.fees, commissionPolicy: { ...EMPTY_CP, ...(config.fees.commissionPolicy ?? {}), capYuanPerOrder: parseFloat(e.target.value) || 0 } } })} />
                  </div>
                  <div className="w-40">
                    <label className="mb-1 block text-xs text-muted-foreground">大工程抽佣封顶 (¥)</label>
                    <Input type="number" data-testid="cp-large-cap" value={config.fees.commissionPolicy?.largeProjectCapYuan ?? 3000}
                      onChange={e => setConfig({ ...config, fees: { ...config.fees, commissionPolicy: { ...EMPTY_CP, ...(config.fees.commissionPolicy ?? {}), largeProjectCapYuan: parseFloat(e.target.value) || 0 } } })} />
                  </div>
                </div>
              </div>

              <div className="flex items-end gap-3 pt-2">
                <div className="w-32">
                  <label className="mb-1 block text-xs text-muted-foreground">满意暂存款 (%)</label>
                  <Input
                    type="number"
                    step="0.1"
                    value={config.fees.satisfactionHold * 100}
                    onChange={e => setConfig({ ...config, fees: { ...config.fees, satisfactionHold: (parseFloat(e.target.value) || 0) / 100 } })}
                  />
                </div>
              </div>
            </CardContent>
          </Card>

          {/* ── 首月冷启动功能开关（仅控制入口外显，直达路由不封禁；免费家庭空间不受影响） ── */}
          <Card>
            <CardHeader>
              <CardTitle>首月功能开关</CardTitle>
              <CardDescription>默认全关渐进放量；修改后约 1 分钟内全站生效（进程短缓存）</CardDescription>
            </CardHeader>
            <CardContent>
              <div className="grid gap-2 sm:grid-cols-2" data-testid="features-panel">
                {PLATFORM_FEATURE_KEYS.map((k) => (
                  <label key={k} className="flex min-h-[44px] items-center gap-2 text-sm">
                    <input type="checkbox" data-testid={`feature-${k}`} checked={config.features?.[k] ?? false}
                      onChange={(e) => setConfig({ ...config, features: { ...normalizePlatformFeatures(config.features), [k]: e.target.checked } })} />
                    {PLATFORM_FEATURE_LABELS[k]}
                  </label>
                ))}
              </div>
            </CardContent>
          </Card>

          {/* ── 信用等级 ── */}
          <Card>
            <CardHeader>
              <CardTitle>信用等级</CardTitle>
              <CardDescription>信用评分对应的等级与权益</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {config.credit.levels.map((level, i) => (
                <div key={i} className="rounded-lg border p-3">
                  <div className="mb-2 flex items-end gap-3">
                    <div className="w-24">
                      <label className="mb-1 block text-xs text-muted-foreground">最低分数</label>
                      <Input
                        type="number"
                        value={level.minScore}
                        onChange={e => updateLevel(i, "minScore", e.target.value)}
                      />
                    </div>
                    <div className="w-32">
                      <label className="mb-1 block text-xs text-muted-foreground">标签</label>
                      <Input
                        value={level.label}
                        onChange={e => updateLevel(i, "label", e.target.value)}
                      />
                    </div>
                    <div className="flex-1">
                      <label className="mb-1 block text-xs text-muted-foreground">权益（逗号分隔）</label>
                      <Input
                        value={level.benefits.join("，")}
                        onChange={e => updateLevel(i, "benefitsStr", e.target.value)}
                      />
                    </div>
                  </div>
                </div>
              ))}
            </CardContent>
          </Card>

          {/* ── 取消规则 ── */}
          <Card>
            <CardHeader>
              <CardTitle>取消惩罚规则</CardTitle>
              <CardDescription>月取消单数达到阈值时触发惩罚</CardDescription>
            </CardHeader>
            <CardContent>
              <div className="grid grid-cols-4 gap-4">
                <div>
                  <label className="mb-1 block text-xs text-muted-foreground">预付阈值（单）</label>
                  <Input
                    type="number"
                    value={config.rules.cancelThreshold}
                    onChange={e => setConfig({ ...config, rules: { ...config.rules, cancelThreshold: parseInt(e.target.value) || 0 } })}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs text-muted-foreground">惩罚阈值（单）</label>
                  <Input
                    type="number"
                    value={config.rules.cancelPenaltyCount}
                    onChange={e => setConfig({ ...config, rules: { ...config.rules, cancelPenaltyCount: parseInt(e.target.value) || 0 } })}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs text-muted-foreground">扣信用分</label>
                  <Input
                    type="number"
                    value={config.rules.cancelPenaltyCredit}
                    onChange={e => setConfig({ ...config, rules: { ...config.rules, cancelPenaltyCredit: parseInt(e.target.value) || 0 } })}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs text-muted-foreground">冻结天数</label>
                  <Input
                    type="number"
                    value={config.rules.cancelPenaltyDays}
                    onChange={e => setConfig({ ...config, rules: { ...config.rules, cancelPenaltyDays: parseInt(e.target.value) || 0 } })}
                  />
                </div>
              </div>
            </CardContent>
          </Card>

          {/* ── 保险池 ── */}
          <Card>
            <CardHeader>
              <CardTitle>保险池</CardTitle>
              <CardDescription>每单保险费率与保障额度分配比例</CardDescription>
            </CardHeader>
            <CardContent>
              <div className="mb-4 w-32">
                <label className="mb-1 block text-xs text-muted-foreground">每单保费率 (%)</label>
                <Input
                  type="number"
                  step="0.1"
                  value={config.insurance.ratePerOrder * 100}
                  onChange={e => setConfig({ ...config, insurance: { ...config.insurance, ratePerOrder: (parseFloat(e.target.value) || 0) / 100 } })}
                />
              </div>
              <div className="grid grid-cols-4 gap-4">
                {(["warranty", "customer", "provider", "sos"] as const).map(k => (
                  <div key={k}>
                    <label className="mb-1 block text-xs text-muted-foreground">
                      {k === "warranty" ? "质保" : k === "customer" ? "客户" : k === "provider" ? "服务方" : "SOS"} (%)
                    </label>
                    <Input
                      type="number"
                      step="0.1"
                      value={config.insurance.poolAllocation[k] * 100}
                      onChange={e => setConfig({
                        ...config,
                        insurance: {
                          ...config.insurance,
                          poolAllocation: { ...config.insurance.poolAllocation, [k]: (parseFloat(e.target.value) || 0) / 100 },
                        },
                      })}
                    />
                  </div>
                ))}
              </div>
              <p className="mt-2 text-xs text-muted-foreground">
                当前总和: {((config.insurance.poolAllocation.warranty + config.insurance.poolAllocation.customer + config.insurance.poolAllocation.provider + config.insurance.poolAllocation.sos) * 100).toFixed(1)}%
              </p>
            </CardContent>
          </Card>
        </div>
      )}
    </>
  )
}
