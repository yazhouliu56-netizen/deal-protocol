"use client"

import { useState, useEffect } from "react"
import { useSession } from "@/components/SessionProvider"
import { toast } from "@/base/platform/toast";
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import {
  Card,
  CardContent,
} from "@/components/ui/card"
import {
  Dialog,
  DialogTrigger,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog"
import { Textarea } from "@/components/ui/textarea"

import { isAdminRoleValue } from "@/lib/role";
interface ReviewItem {
  id: string
  type: "protocol" | "provider_qualification" | "skill_cert"
  status: string
  category: string
  risk_tier?: string
  final_price?: number
  qualification_type?: string
  skills?: string[]
  hasCertificates?: boolean
  certImages?: string[]
  certNotes?: string[]
  created_at: string
  user: { name: string; phone: string } | null
}

export default function AdminReviewPage() {
  const { user: session } = useSession()
  const [items, setItems] = useState<ReviewItem[]>([])
  const [loading, setLoading] = useState(true)
  const [actionId, setActionId] = useState<string | null>(null)
  const [actionType, setActionType] = useState<"approve" | "reject">("approve")
  const [reason, setReason] = useState("")
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null)
  // 模块10 AI 初审官：逐项意见 + 低风险自动通过开关（服务端护栏：法定高危永不自动过）
  const [aiAdvice, setAiAdvice] = useState<Record<string, { available?: boolean; clear?: boolean; consistent?: boolean; advice?: string; statutoryHigh?: boolean; autoApproved?: boolean }>>({})
  const [aiBusyId, setAiBusyId] = useState("")
  const [aiAuto, setAiAuto] = useState(false)

  const runAiCheck = async (itemId: string) => {
    setAiBusyId(itemId)
    try {
      const res = await fetch("/api/admin/review/ai-check", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ profileId: itemId, autoApprove: aiAuto }),
      })
      const j = (await res.json().catch(() => null)) as { clear?: boolean; consistent?: boolean; advice?: string; available?: boolean; statutoryHigh?: boolean; autoApproved?: boolean } | null
      if (j) setAiAdvice((prev) => ({ ...prev, [itemId]: j }))
      if (j?.autoApproved) toast("AI 初审通过，资质已自动开通", "success")
    } catch {
      setAiAdvice((prev) => ({ ...prev, [itemId]: { available: false, advice: "AI 初审调用失败，请人工审核" } }))
    } finally {
      setAiBusyId("")
    }
  }
  const [submitting, setSubmitting] = useState(false)

  const fetchItems = async () => {
    try {
      const res = await fetch("/api/admin/review")
      if (!res.ok) throw new Error("加载失败")
      const data = await res.json()
      setItems(data.items ?? [])
    } catch {
      toast("加载审核列表失败", "error")
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    if (!isAdminRoleValue(session?.role)) return
    const init = async () => {
      await fetchItems()
    }
    init()
  }, [session])

  const handleAction = async () => {
    setSubmitting(true)
    try {
      const res = await fetch("/api/admin/review", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ itemId: actionId, itemType: items.find(i => i.id === actionId)?.type, action: actionType, reason }),
      })
      if (!res.ok) {
        const d = await res.json()
        toast(d.error || "操作失败", "error")
        return
      }
      toast(actionType === "approve" ? "已通过" : "已拒绝", "success")
      setActionId(null)
      setReason("")
      setLoading(true)
      fetchItems()
    } catch {
      toast("网络错误", "error")
    } finally {
      setSubmitting(false)
    }
  }

  const getTypeLabel = (type: string) => {
    return type === "protocol" ? "协议" : type === "skill_cert" ? "技能证照" : "资质认证"
  }

  const getTypeBadge = (type: string) => {
    return type === "protocol"
      ? <Badge variant="outline" className="border-blue-200 text-blue-700 bg-blue-50">协议</Badge>
      : type === "skill_cert"
        ? <Badge variant="outline" className="border-rose-200 text-rose-700 bg-rose-50">技能证照</Badge>
        : <Badge variant="outline" className="border-green-200 text-green-700 bg-green-50">资质</Badge>
  }

  const getRiskBadge = (tier?: string) => {
    if (!tier) return null
    const map: Record<string, { label: string; color: string }> = {
      low: { label: "低风险", color: "bg-emerald-50 text-emerald-700 border-0" },
      medium: { label: "中风险", color: "bg-amber-50 text-amber-700 border-0" },
      high: { label: "高风险", color: "bg-rose-50 text-rose-700 border-0" },
    }
    const c = map[tier] ?? { label: tier, color: "bg-gray-100" }
    return <Badge className={c.color}>{c.label}</Badge>
  }

  return (
    <>
      <div className="mx-auto max-w-5xl">
        <div className="mb-8 flex items-center justify-between">
          <div>
            <h1 className="text-2xl font-bold text-slate-900">技能证照与协议审核台</h1>
            <p className="mt-1 text-sm text-slate-500">高敏技能预审（CERT_REQUIRED）开通/驳回、待确认协议与资质认证</p>
            <label className="mt-2 flex min-h-[36px] items-center gap-2 text-xs font-bold text-slate-600">
              <input
                type="checkbox"
                aria-label="低风险资质 AI 自动初审通过"
                data-testid="cert-ai-auto-toggle"
                checked={aiAuto}
                onChange={(e) => setAiAuto(e.target.checked)}
                className="size-4"
              />
              低风险资质 AI 自动初审通过（法定高危类永不自动过，服务端护栏）
            </label>
          </div>
          <Button variant="outline" onClick={() => { setLoading(true); fetchItems() }} disabled={loading} className="rounded-xl">
            刷新
          </Button>
        </div>

      {loading ? (
        <div className="space-y-4">
          {[...Array(3)].map((_, i) => (
            <div key={i} className="h-32 animate-pulse rounded-2xl bg-slate-200" />
          ))}
        </div>
      ) : items.length === 0 ? (
        <Card className="rounded-2xl border-slate-200/60">
          <CardContent className="py-16 text-center">
            <p className="text-lg text-slate-500">暂无待审核项</p>
            <p className="mt-1 text-sm text-slate-400">所有协议和资质都已处理完毕</p>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-3">
          {items.map((item) => (
            <Card key={item.id} className="rounded-2xl border-slate-200/60 transition-all hover:shadow-sm">
              <CardContent className="p-5">
                <div className="flex items-start justify-between gap-4">
                  <div className="flex-1 space-y-3">
                    <div className="flex items-center gap-2">
                      {getTypeBadge(item.type)}
                      {(item.type === "protocol" || item.type === "skill_cert") && getRiskBadge(item.risk_tier)}
                    </div>

                    <div className="grid gap-3 text-sm sm:grid-cols-3">
                      <div>
                        <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">分类</span>
                        <p className="mt-0.5 font-medium text-slate-900">{item.category}</p>
                      </div>
                      {item.type === "provider_qualification" && (
                        <div>
                          <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">资质类型</span>
                          <p className="mt-0.5 font-medium text-slate-900">{item.qualification_type}</p>
                        </div>
                      )}
                      {item.type === "skill_cert" && (
                        <div>
                          <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">预审技能标签</span>
                          <p className="mt-0.5 font-medium text-slate-900">
                            {(item.skills ?? []).join("、") || "—"}
                            <span className="ml-2 text-xs text-slate-500">
                              {item.hasCertificates ? "已提交证照材料" : "尚未提交证照材料"}
                            </span>
                          </p>
                          {/* 模块7 证书原图：缩略图 + 点击灯箱放大（管理员专属数据） */}
                          {(item.certImages?.length ?? 0) > 0 && (
                            <div className="mt-2 flex flex-wrap gap-2" data-testid="cert-thumbs">
                              {item.certImages!.map((u, i) => (
                                <button key={i} type="button" aria-label={`证书图片 ${i + 1}`} onClick={() => setLightboxUrl(u)} className="overflow-hidden rounded-lg border border-slate-200">
                                  {/* eslint-disable-next-line @next/next/no-img-element -- 证书存图 */}
                                  <img src={u} alt={`资质证书 ${i + 1}`} className="h-20 w-20 object-cover" />
                                </button>
                              ))}
                            </div>
                          )}
                          {(item.certNotes?.length ?? 0) > 0 && (
                            <p className="mt-1.5 text-xs leading-5 text-slate-500">资质说明：{item.certNotes!.join("；")}</p>
                          )}
                          {/* 模块10 AI 视觉初审官 */}
                          {(item.certImages?.length ?? 0) > 0 && (
                            <div className="mt-2" data-testid="cert-ai-check">
                              <button
                                type="button"
                                disabled={aiBusyId === item.id}
                                onClick={() => void runAiCheck(item.id)}
                                className="inline-flex min-h-[36px] items-center rounded-full bg-sky-600 px-3 text-xs font-bold text-white disabled:opacity-50"
                              >
                                {aiBusyId === item.id ? "AI 初审中…" : "🤖 AI 视觉初审"}
                              </button>
                              {aiAdvice[item.id] && (
                                <p className="mt-1.5 rounded-lg bg-sky-50 px-2.5 py-1.5 text-xs leading-5 text-sky-900" data-testid="cert-ai-advice">
                                  初审意见：{aiAdvice[item.id].advice || "—"}
                                  {" · "}
                                  {aiAdvice[item.id].available === false
                                    ? "AI 不可用，请人工审核"
                                    : aiAdvice[item.id].autoApproved
                                      ? "已自动通过并开通资质"
                                      : aiAdvice[item.id].statutoryHigh
                                        ? "法定高危类保留人工终审"
                                        : "请结合上方原图人工终审"}
                                </p>
                              )}
                            </div>
                          )}
                        </div>
                      )}
                      {item.final_price != null && (
                        <div>
                          <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">金额</span>
                          <p className="mt-0.5 font-medium text-slate-900 tabular-nums">¥{item.final_price.toFixed(2)}</p>
                        </div>
                      )}
                      <div>
                        <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">提交时间</span>
                        <p className="mt-0.5 font-medium text-slate-900">{new Date(item.created_at).toLocaleString("zh-CN")}</p>
                      </div>
                    </div>

                    {item.user && (
                      <div className="text-xs text-slate-500">
                        {item.user.name} ({item.user.phone})
                      </div>
                    )}
                  </div>

                  <div className="flex shrink-0 gap-2">
                    <Dialog
                      open={actionId === item.id && actionType === "approve"}
                      onOpenChange={(open) => {
                        if (open) { setActionId(item.id); setActionType("approve"); setReason("") }
                        else setActionId(null)
                      }}
                    >
                      <DialogTrigger render={<Button variant="default" size="sm" className="rounded-lg" />}>
                        通过
                      </DialogTrigger>
                      <DialogContent>
                        <DialogHeader>
                          <DialogTitle>确认通过</DialogTitle>
                          <DialogDescription>
                            {getTypeLabel(item.type)} - {item.category}
                          </DialogDescription>
                        </DialogHeader>
                        <div className="space-y-3 py-2">
                          <div className="space-y-1">
                            <label className="text-sm font-medium">备注（可选）</label>
                            <Textarea
                              placeholder="填写通过备注..."
                              value={reason}
                              onChange={(e) => setReason(e.target.value)}
                              rows={2}
                              className="rounded-xl"
                            />
                          </div>
                        </div>
                        <DialogFooter>
                          <Button variant="outline" onClick={() => setActionId(null)} className="rounded-xl">取消</Button>
                          <Button onClick={handleAction} disabled={submitting} className="rounded-xl">
                            {submitting ? "处理中..." : "确认通过"}
                          </Button>
                        </DialogFooter>
                      </DialogContent>
                    </Dialog>

                    <Dialog
                      open={actionId === item.id && actionType === "reject"}
                      onOpenChange={(open) => {
                        if (open) { setActionId(item.id); setActionType("reject"); setReason("") }
                        else setActionId(null)
                      }}
                    >
                      <DialogTrigger render={<Button variant="destructive" size="sm" className="rounded-lg" />}>
                        拒绝
                      </DialogTrigger>
                      <DialogContent>
                        <DialogHeader>
                          <DialogTitle>确认拒绝</DialogTitle>
                          <DialogDescription>
                            {getTypeLabel(item.type)} - {item.category}
                          </DialogDescription>
                        </DialogHeader>
                        <div className="space-y-3 py-2">
                          <div className="space-y-1">
                            <label className="text-sm font-medium">拒绝原因 <span className="text-destructive">*</span></label>
                            <Textarea
                              placeholder="请填写拒绝原因..."
                              value={reason}
                              onChange={(e) => setReason(e.target.value)}
                              rows={3}
                              className="rounded-xl"
                            />
                          </div>
                        </div>
                        <DialogFooter>
                          <Button variant="outline" onClick={() => setActionId(null)} className="rounded-xl">取消</Button>
                          <Button variant="destructive" onClick={handleAction} disabled={submitting || !reason.trim()} className="rounded-xl">
                            {submitting ? "处理中..." : "确认拒绝"}
                          </Button>
                        </DialogFooter>
                      </DialogContent>
                    </Dialog>
                  </div>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
      </div>
      {/* 模块7 证书灯箱 */}
      {lightboxUrl && (
        <div
          className="fixed inset-0 z-[90] flex items-center justify-center bg-black/70 p-4"
          role="dialog"
          aria-label="证书大图"
          data-testid="cert-lightbox"
          onClick={() => setLightboxUrl(null)}
        >
          {/* eslint-disable-next-line @next/next/no-img-element -- 证书存图 */}
          <img src={lightboxUrl} alt="资质证书大图" className="max-h-[88dvh] max-w-full rounded-2xl object-contain shadow-2xl" />
        </div>
      )}
    </>
  )
}
