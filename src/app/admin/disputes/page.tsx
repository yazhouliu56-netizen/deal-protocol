"use client"

import React, { useState, useEffect, useCallback } from "react"
import { toast, updateToast } from "@/base/platform/toast";
import { ShieldAlert, Scale, CheckCircle2, AlertTriangle, ArrowRight, RefreshCw, Image as ImageIcon } from "lucide-react"
import { LightboxShell, ModalShell } from "@/components/shared/ModalShell"
import WarrantyReviewSection from "@/components/admin/WarrantyReviewSection"

interface DisputeItem {
  id: string
  source?: "contract" | "legacy"
  contractId?: string | null
  order_id: string
  initiator_id: string
  reason: string
  evidence_urls?: string[]
  evidence?: unknown
  responderEvidence?: unknown
  proposal?: { ratio: number | null; amount: number | null; by: string | null; status: string | null } | null
  aiSuggestion?: { ratio: number | null; rationale: string | null } | null
  status: "pending" | "refunded" | "force_settled" | "OPEN" | "RESOLVED" | "REJECTED" | "PENDING_REVIEW"
  created_at: string
  demand_title?: string
  demand_price?: number
}

// 模块7 全证据包（/api/admin/disputes/evidence）
interface EvidencePack {
  legacy: boolean
  disputeId: string | null
  contractId: string | null
  demandId: string | null
  amountYuan: number | null
  messages: Array<{ id: string; senderRole: string; msgType: string; content: string; image: string | null; createdAt: string }>
  scenePhotos: string[]
  proofs: Array<{ milestoneId: string | null; title: string; images: string[]; createdAt: string | null }>
  initiatorEvidence: { text: string; photos: string[] }
  responderEvidence: { text: string; photos: string[] }
  aiSuggestion: { ratio: number | null; rationale: string | null } | null
  sos: { triggeredBy: string | null; createdAt: string | null } | null
  trailSummary: { points: number; lastAt: string | null; lastLat: number | null; lastLng: number | null } | null
  preview: { totalYuan: number; commissionRate: number; channelProvider: string | null; channelRates: { wechat: number; alipay: number; stripe: number } } | null
}

export default function AdminDisputesWorkspace() {
  const [disputes, setDisputes] = useState<DisputeItem[]>([])
  const [selectedDispute, setSelectedDispute] = useState<DisputeItem | null>(null)
  const [isLoading, setIsLoading] = useState<boolean>(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [isProcessing, setIsProcessing] = useState<boolean>(false)
  const [showModal, setShowModal] = useState<{ active: boolean; type: "refund" | "force_settle" | null }>({
    active: false,
    type: null,
  })
  // 模块7 全证据包 + 比例裁决预览 + 灯箱
  const [evidencePack, setEvidencePack] = useState<EvidencePack | null>(null)
  const [arbRatio, setArbRatio] = useState<number>(100)
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null)
  const selectedId = selectedDispute?.id ?? null
  useEffect(() => {
    if (!selectedId) return
    let cancelled = false
    void (async () => {
      try {
        const r = await fetch(`/api/admin/disputes/evidence?disputeId=${encodeURIComponent(selectedId)}`)
        const j = (await r.json().catch(() => null)) as EvidencePack | null
        if (cancelled) return
        setEvidencePack(r.ok ? j : null)
        const ai = j?.aiSuggestion?.ratio
        if (typeof ai === "number") setArbRatio(Math.max(0, Math.min(100, ai)))
      } catch {
        if (!cancelled) setEvidencePack(null)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [selectedId])

  // 仅当前选中案件的证据包有效（切换案件时旧包不串台）
  const packForSelected = evidencePack && evidencePack.disputeId === selectedDispute?.id ? evidencePack : null

  // 比例结算预览：与 settleDisputeByRatio 同公式（退款额 / 服务方实得(扣佣金通道费) / 平台费）
  const previewCalc = (() => {
    const totalYuan = packForSelected?.preview?.totalYuan ?? packForSelected?.amountYuan ?? selectedDispute?.demand_price ?? 0
    const ratio = Math.max(0, Math.min(100, Number.isFinite(arbRatio) ? arbRatio : 0))
    const totalCents = Math.round(totalYuan * 100)
    const refundCents = Math.round((totalCents * ratio) / 100)
    const grossCents = Math.max(0, totalCents - refundCents)
    const commissionRate = packForSelected?.preview?.commissionRate ?? 0
    const commissionCents = Math.round(grossCents * commissionRate)
    const rates = packForSelected?.preview?.channelRates
    const prov = packForSelected?.preview?.channelProvider
    const rate = prov === "stripe" ? (rates?.stripe ?? 0) : prov === "alipay" ? (rates?.alipay ?? 0) : prov === "wechat" ? (rates?.wechat ?? 0) : 0
    const channelFeeCents = Math.round((grossCents / 100) * rate * 100)
    const netCents = Math.max(0, grossCents - commissionCents - channelFeeCents)
    const platformCents = totalCents - refundCents - netCents
    return { refundYuan: refundCents / 100, netYuan: netCents / 100, platformYuan: platformCents / 100 }
  })()
  // 模块5 管理员只读安全视图（SOS 事件 + 守护轨迹摘要，坐标已脱敏）
  const [sosEvents, setSosEvents] = useState<Array<{ id: string; protocolId: string | null; triggeredBy: string | null; lat: number | null; lng: number | null; createdAt: string | null }>>([])
  const [sosTrails, setSosTrails] = useState<Array<{ demandId: string; points: number; lastAt: string | null; lastLat: number | null; lastLng: number | null }>>([])
  useEffect(() => {
    let cancelled = false
    void fetch("/api/admin/sos")
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (cancelled || !j) return
        if (Array.isArray(j.events)) setSosEvents(j.events)
        if (Array.isArray(j.trails)) setSosTrails(j.trails)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [])

  const fetchDisputes = useCallback(async () => {
    setIsLoading(true)
    setLoadError(null)
    try {
      const response = await fetch("/api/admin/disputes/list")
      if (response.ok) {
        const data = await response.json()
        setDisputes(Array.isArray(data) ? data : (data.items ?? []))
      } else {
        // 后端异常必须如实暴露：空态 + 错误重试，严禁注入假案宗掩盖故障。
        setDisputes([])
        setLoadError(`纠纷队列加载失败（${response.status}），请重试`)
      }
    } catch (e) {
      console.error(e)
      setDisputes([])
      setLoadError("网络错误，纠纷队列加载失败，请重试")
    } finally {
      setIsLoading(false)
    }
  }, [])

  useEffect(() => {
    const init = async () => {
      await fetchDisputes()
    }
    init()
  }, [fetchDisputes])

  const handleArbitrateAction = async () => {
    if (!selectedDispute || !showModal.type) return
    setIsProcessing(true)
    const toastId = toast("上帝裁决执行中，安全更新物理流水账目...", "info")

    try {
      const response = await fetch("/api/admin/arbitrate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          selectedDispute.source === "contract"
            ? { disputeId: selectedDispute.id, action: showModal.type === "refund" ? "refund" : "force_settle", refundPct: Math.max(0, Math.min(100, arbRatio)) }
            : {
                orderId: selectedDispute.order_id,
                action: showModal.type === "refund" ? "refund" : "force_settle",
              },
        ),
      })

      const result = await response.json()

      if (!response.ok) {
        throw new Error(result.error || "判决端点响应失败")
      }

      updateToast(toastId, "判决生效！资金事务性流转已安全合拢", "success")

      setDisputes((prev) => prev.filter((item) => item.id !== selectedDispute.id))
      setSelectedDispute(null)
      setShowModal({ active: false, type: null })
    } catch (error: unknown) {
      updateToast(toastId, `裁决中断: ${error instanceof Error ? error.message : String(error)}`, "error")
    } finally {
      setIsProcessing(false)
    }
  }

  return (
    <div className="space-y-4 font-sans">
      <div className="flex items-center justify-between border-b border-[var(--color-duo-swan)] pb-5 mb-6">
        <div className="flex items-center gap-3">
          <div className="p-2.5 bg-amber-500/10 border border-amber-500/20 text-amber-600 rounded-xl">
            <Scale className="w-6 h-6" />
          </div>
          <div>
            <h1 className="text-xl font-bold tracking-tight">上帝仲裁工作台</h1>
            <p className="text-xs text-[var(--color-duo-wolf)] mt-0.5">面向托管资金纠纷的终极判定控制中心 · 具备物理划账最高系统权限</p>
          </div>
        </div>
        <button
          onClick={fetchDisputes}
          className="p-2 text-[var(--color-duo-wolf)] hover:text-[var(--color-duo-eel)] border border-[var(--color-duo-swan)] rounded-xl hover:bg-[var(--color-duo-polar)] transition flex items-center gap-1.5 text-xs"
        >
          <RefreshCw className="w-3.5 h-3.5" /> 刷新队列
        </button>
      </div>

      {/* 批17B 质保超范围申辩复核区（AI 初审建议 + 一键裁定，申辩期间免扣分） */}
      <WarrantyReviewSection />

      {/* 模块5 安全告警只读区：SOS 事件与守护轨迹摘要（坐标脱敏至 3 位小数） */}
      <section className="rounded-2xl border border-red-200 bg-red-50/60 p-4" data-testid="admin-sos-section">
        <h2 className="flex items-center gap-2 text-sm font-bold text-red-800">
          <ShieldAlert className="size-4" /> 安全告警（SOS）与守护轨迹摘要
        </h2>
        {sosEvents.length === 0 ? (
          <p className="mt-2 text-xs text-[var(--color-duo-wolf)]">暂无 SOS 事件记录</p>
        ) : (
          <ul className="mt-2 space-y-1.5 text-xs leading-5 text-[var(--color-duo-eel)]">
            {sosEvents.slice(0, 10).map((e) => (
              <li key={e.id} className="flex flex-wrap items-baseline gap-x-2 border-b border-red-100 pb-1">
                <b className="text-red-700">SOS</b>
                <span>触发方 {e.triggeredBy ? `${e.triggeredBy.slice(0, 8)}…` : "—"}</span>
                {e.lat != null && e.lng != null && <span>位置约 ({e.lat}, {e.lng})</span>}
                <span className="text-[var(--color-duo-hare)]">{e.createdAt ? new Date(e.createdAt).toLocaleString() : ""}</span>
              </li>
            ))}
          </ul>
        )}
        {sosTrails.length > 0 && (
          <div className="mt-3">
            <p className="text-xs font-bold text-[var(--color-duo-eel)]">守护轨迹摘要（最新更新在前）</p>
            <ul className="mt-1 space-y-1 text-xs leading-5 text-[var(--color-duo-wolf)]">
              {sosTrails.slice(0, 8).map((t) => (
                <li key={t.demandId}>
                  需求 {t.demandId.slice(0, 8)}… · {t.points} 个面包屑点 · 最新 {t.lastAt ? new Date(t.lastAt).toLocaleString() : "—"}
                  {t.lastLat != null && t.lastLng != null ? ` · 约 (${t.lastLat}, ${t.lastLng})` : ""}
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>

      <div className="block lg:flex lg:gap-6">
        <div className="w-full lg:w-7/12 mb-6 lg:mb-0">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-[var(--color-duo-wolf)] mb-3 flex items-center gap-2">
            待处理纠纷队列 ({disputes.filter((d) => d.status === "pending" || d.status === "OPEN").length})
          </h2>

          {isLoading ? (
            <div className="border border-[var(--color-duo-swan)] bg-white rounded-2xl p-12 text-center text-[var(--color-duo-wolf)] text-sm">
              <RefreshCw className="w-5 h-5 animate-spin mx-auto mb-3 text-[var(--color-duo-hare)]" />
              正在提取云端物理纠纷链条档案...
            </div>
          ) : loadError ? (
            <div className="border border-rose-200 bg-rose-50 rounded-2xl p-12 text-center text-sm">
              <p className="text-rose-700">{loadError}</p>
              <button
                type="button"
                onClick={fetchDisputes}
                className="mt-4 rounded-xl bg-rose-600 px-4 py-2 text-sm font-bold text-white hover:bg-rose-500"
              >
                重新加载
              </button>
            </div>
          ) : disputes.length === 0 ? (
            <div className="border border-[var(--color-duo-swan)] bg-white rounded-2xl p-12 text-center text-[var(--color-duo-wolf)] text-sm">
              <CheckCircle2 className="w-8 h-8 text-emerald-500 mx-auto mb-3" />
              当前全站所有订单资金咬合完美，无可挑剔，监管天平处于静止平衡状态。
            </div>
          ) : (
            <div className="space-y-3.5">
              {disputes.map((item) => (
                <div
                  key={item.id}
                  onClick={() => setSelectedDispute(item)}
                  className={`p-5 rounded-2xl border transition-all duration-200 cursor-pointer text-left ${
                    selectedDispute?.id === item.id
                      ? "bg-white border-[var(--color-duo-swan)] ring-1 ring-[var(--color-duo-swan)]"
                      : "bg-white border-[var(--color-duo-swan)] hover:bg-[var(--color-duo-polar)] hover:border-[var(--color-duo-swan)]"
                  }`}
                >
                  <div className="flex items-start justify-between gap-4 mb-2.5">
                    <span className="text-xs font-mono px-2.5 py-0.5 rounded-md bg-[var(--color-duo-swan)] text-[var(--color-duo-eel)] border border-[var(--color-duo-swan)]">
                      {item.source === "contract" ? `合同争议 · ${(item.contractId ?? "").slice(0, 8)}` : `ID: ${item.order_id}`}
                      {item.proposal?.status === "pending" ? " · 有待响应和解" : ""}
                    </span>
                    <span className="text-sm font-semibold text-emerald-700 font-mono">
                      {item.demand_price != null ? `¥${item.demand_price.toFixed(2)}` : "合同域"}
                    </span>
                  </div>
                  <h3 className="text-sm font-medium text-[var(--color-duo-eel)] mb-2 truncate">
                    {item.demand_title}
                  </h3>
                  <p className="text-xs text-[var(--color-duo-wolf)] line-clamp-2 leading-relaxed">
                    {item.reason}
                  </p>
                  <div className="mt-3.5 pt-3 border-t border-[var(--color-duo-swan)] flex items-center justify-between text-xs text-[var(--color-duo-wolf)]">
                    <span>申诉人ID: {item.initiator_id}</span>
                    <span>提交于: {new Date(item.created_at).toLocaleString()}</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="w-full lg:w-5/12">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-[var(--color-duo-wolf)] mb-3">
            上帝裁决控制台面板
          </h2>

          {selectedDispute ? (
            <div className="border border-[var(--color-duo-swan)] bg-white rounded-2xl p-5 sticky top-6">
              <div className="mb-4">
                <span className="text-xs uppercase tracking-widest text-amber-600 font-bold bg-amber-500/10 px-2 py-0.5 rounded border border-amber-500/20">
                  当前审阅案件
                </span>
                <h3 className="text-base font-bold text-[var(--color-duo-eel)] mt-2">
                  {selectedDispute.demand_title}
                </h3>
                <div className="flex gap-4 mt-2 text-xs font-mono text-[var(--color-duo-wolf)]">
                  <p>订单号: <span className="text-[var(--color-duo-eel)]">{selectedDispute.order_id}</span></p>
                  <p>担保资金: <span className="text-emerald-700 font-semibold">¥{selectedDispute.demand_price?.toFixed(2)}</span></p>
                </div>
              </div>

              <div className="bg-[var(--color-duo-polar)] rounded-xl p-4 border border-[var(--color-duo-swan)] mb-5">
                <h4 className="text-xs font-medium text-[var(--color-duo-wolf)] mb-2 flex items-center gap-1.5">
                  <AlertTriangle className="w-3.5 h-3.5 text-amber-600" /> 客户控诉及索赔理由：
                </h4>
                <p className="text-xs text-[var(--color-duo-eel)] leading-relaxed">
                  {selectedDispute.reason}
                </p>

                {selectedDispute.proposal?.status === "pending" && (
                  <p className="mt-3 rounded-lg bg-white px-3 py-2 text-xs text-[var(--color-duo-blue-ink)] border border-[var(--color-duo-swan)]">
                    当事人和解提议中：退 {selectedDispute.proposal.ratio ?? "—"}%（¥{selectedDispute.proposal.amount ?? "—"}），等待对方响应；也可直接裁决。
                  </p>
                )}
                {/* 模块7 全证据包：IM / 现场+完工图 / 反证图文 / AI 建议 / 本案 SOS 与轨迹 */}
                {packForSelected?.legacy && (
                  <p className="mt-3 rounded-lg bg-amber-100 px-3 py-2 text-xs font-bold text-amber-800" data-testid="admin-evidence-legacy">
                    历史记录（只读）：遗留争议仅供留存查看，不可经新裁决路径处置。
                  </p>
                )}
                {!packForSelected && <p className="mt-3 text-xs text-[var(--color-duo-wolf)]">正在拉取本案全证据包（聊天记录与图片）…</p>}
                {packForSelected && !packForSelected.legacy && (
                  <div className="mt-3 space-y-3">
                    {(packForSelected.aiSuggestion ?? selectedDispute.aiSuggestion) && (
                      <div className="rounded-lg bg-white px-3 py-2.5 border border-[var(--color-duo-swan)]" data-testid="admin-evidence-ai">
                        <p className="text-xs font-bold text-[var(--color-duo-eel)]">
                          AI 议会建议：退 {(packForSelected.aiSuggestion ?? selectedDispute.aiSuggestion)?.ratio ?? "—"}%
                        </p>
                        <p className="mt-0.5 text-xs leading-5 text-[var(--color-duo-wolf)]">
                          {(packForSelected.aiSuggestion ?? selectedDispute.aiSuggestion)?.rationale ?? "暂无理据说明"}
                        </p>
                      </div>
                    )}
                    <div data-testid="admin-evidence-im">
                      <p className="text-xs font-bold text-[var(--color-duo-eel)] mb-1.5">① 合同 IM 记录（只读）</p>
                      <div className="max-h-56 space-y-1.5 overflow-y-auto rounded-lg bg-white p-2.5 border border-[var(--color-duo-swan)]">
                        {packForSelected.messages.length === 0 && <p className="text-xs text-[var(--color-duo-hare)]">本案无聊天记录</p>}
                        {packForSelected.messages.map((m) => (
                          <div key={m.id} className={m.msgType === "system_event" ? "flex justify-center" : `flex ${m.senderRole === "customer" ? "justify-start" : "justify-end"}`}>
                            <span className={`max-w-[85%] rounded-2xl px-3 py-1.5 text-xs leading-5 ${m.msgType === "system_event" ? "bg-[var(--color-duo-polar)] text-[var(--color-duo-wolf)]" : m.senderRole === "customer" ? "bg-[var(--color-duo-polar)] text-[var(--color-duo-eel)]" : "bg-[var(--color-duo-green)] text-neutral-900"}`}>
                              <b className="mr-1 text-[10px] opacity-70">{m.senderRole === "system" ? "系统" : m.senderRole === "customer" ? "需求方" : "服务方"}</b>
                              {m.image && (
                                <button type="button" aria-label="查看聊天图片" onClick={() => setLightboxUrl(m.image)} className="mb-1 block">
                                  {/* eslint-disable-next-line @next/next/no-img-element -- 合同存证图 */}
                                  <img src={m.image} alt="聊天图片" className="max-h-28 w-auto rounded-lg" />
                                </button>
                              )}
                              {m.content}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                    <div data-testid="admin-evidence-photos">
                      <p className="text-xs font-bold text-[var(--color-duo-eel)] mb-1.5 flex items-center gap-1">
                        <ImageIcon className="w-3.5 h-3.5" /> ② 发单现场照 + 各期完工原图（点击放大）
                      </p>
                      {packForSelected.scenePhotos.length === 0 && packForSelected.proofs.length === 0 ? (
                        <p className="text-xs text-[var(--color-duo-hare)]">本案暂无图片证据</p>
                      ) : (
                        <div className="space-y-2">
                          {packForSelected.scenePhotos.length > 0 && (
                            <div className="flex flex-wrap gap-1.5">
                              <span className="w-full text-[11px] font-bold text-[var(--color-duo-wolf)]">发单现场</span>
                              {packForSelected.scenePhotos.map((u, i) => (
                                <button key={`scene-${i}`} type="button" aria-label={`现场照 ${i + 1}`} onClick={() => setLightboxUrl(u)} className="overflow-hidden rounded-lg">
                                  {/* eslint-disable-next-line @next/next/no-img-element -- 存证图 */}
                                  <img src={u} alt={`发单现场照 ${i + 1}`} className="h-16 w-16 object-cover" />
                                </button>
                              ))}
                            </div>
                          )}
                          {packForSelected.proofs.map((p, pi) => (
                            <div key={`proof-${pi}`} className="flex flex-wrap gap-1.5">
                              <span className="w-full text-[11px] font-bold text-[var(--color-duo-wolf)]">
                                完工交验{p.title ? ` · ${p.title}` : ""}{p.createdAt ? ` · ${p.createdAt.slice(0, 16).replace("T", " ")}` : ""}
                              </span>
                              {p.images.map((u, i) => (
                                <button key={`proof-${pi}-${i}`} type="button" aria-label={`完工图 ${i + 1}`} onClick={() => setLightboxUrl(u)} className="overflow-hidden rounded-lg">
                                  {/* eslint-disable-next-line @next/next/no-img-element -- 存证图 */}
                                  <img src={u} alt={`完工原图 ${i + 1}`} className="h-16 w-16 object-cover" />
                                </button>
                              ))}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                    <div className="grid gap-2 sm:grid-cols-2" data-testid="admin-evidence-counter">
                      {[
                        ["发起方举证", packForSelected.initiatorEvidence],
                        ["被诉方反证", packForSelected.responderEvidence],
                      ].map(([label, ev]) => (
                        <div key={label as string} className="rounded-lg bg-white px-3 py-2.5 border border-[var(--color-duo-swan)]">
                          <p className="text-xs font-bold text-[var(--color-duo-eel)] mb-1">③ {label as string}</p>
                          <p className="text-xs leading-5 text-[var(--color-duo-eel)]">{(ev as { text: string }).text || "（无文字）"}</p>
                          <div className="mt-1.5 flex flex-wrap gap-1.5">
                            {(ev as { photos: string[] }).photos.map((u, i) => (
                              <button key={i} type="button" aria-label={`${label as string}图片 ${i + 1}`} onClick={() => setLightboxUrl(u)} className="overflow-hidden rounded-lg">
                                {/* eslint-disable-next-line @next/next/no-img-element -- 反证存图 */}
                                <img src={u} alt={`${label as string}图片 ${i + 1}`} className="h-14 w-14 object-cover" />
                              </button>
                            ))}
                          </div>
                        </div>
                      ))}
                    </div>
                    <div data-testid="admin-evidence-sos">
                      <p className="text-xs font-bold text-[var(--color-duo-eel)] mb-1">⑤ 本案安全状态</p>
                      {packForSelected.sos ? (
                        <p className="text-xs leading-5 text-red-700">
                          本案曾触发 SOS（触发方 {String(packForSelected.sos.triggeredBy ?? "—").slice(0, 8)}…，{packForSelected.sos.createdAt ? packForSelected.sos.createdAt.slice(0, 16).replace("T", " ") : ""}）
                        </p>
                      ) : (
                        <p className="text-xs text-[var(--color-duo-wolf)]">本案无 SOS 记录</p>
                      )}
                      {packForSelected.trailSummary ? (
                        <p className="text-xs leading-5 text-[var(--color-duo-wolf)]">
                          守护轨迹共 {packForSelected.trailSummary.points} 点，最新 {packForSelected.trailSummary.lastAt ? packForSelected.trailSummary.lastAt.slice(0, 16).replace("T", " ") : "—"}
                          {packForSelected.trailSummary.lastLat != null && packForSelected.trailSummary.lastLng != null ? ` · 约 (${packForSelected.trailSummary.lastLat}, ${packForSelected.trailSummary.lastLng})` : ""}
                        </p>
                      ) : (
                        <p className="text-xs text-[var(--color-duo-wolf)]">本案无守护轨迹点</p>
                      )}
                    </div>
                  </div>
                )}
              </div>

              {/* 模块7 比例裁决：管理员直接调整退款比例 0–100%，预览与后台结算同公式分毫不差 */}
              <div className="space-y-3">
                <div className="p-3.5 bg-[var(--color-duo-polar)] border border-[var(--color-duo-swan)] rounded-xl">
                  <label className="block text-xs font-bold text-[var(--color-duo-eel)]">
                    裁决退款比例（退给客户 %，其余结算服务方）
                    <span className="mt-1.5 flex items-center gap-2">
                      <input
                        type="number"
                        min={0}
                        max={100}
                        aria-label="裁决退款比例"
                        data-testid="arb-ratio-input"
                        value={arbRatio}
                        disabled={selectedDispute.source === "legacy" || packForSelected?.legacy === true}
                        onChange={(e) => setArbRatio(Math.max(0, Math.min(100, Number(e.target.value) || 0)))}
                        className="min-h-[44px] w-28 rounded-xl border border-[var(--color-duo-swan)] bg-white px-3 text-base font-bold text-[var(--color-duo-eel)] outline-none focus:border-[var(--color-duo-blue)] disabled:opacity-50"
                      />
                      <span className="text-sm text-[var(--color-duo-wolf)]">%</span>
                      {(packForSelected?.aiSuggestion ?? selectedDispute.aiSuggestion)?.ratio != null && (
                        <button
                          type="button"
                          data-testid="arb-ai-fill"
                          onClick={() => {
                            const ai = (packForSelected?.aiSuggestion ?? selectedDispute.aiSuggestion)?.ratio;
                            if (typeof ai === "number") setArbRatio(Math.max(0, Math.min(100, ai)));
                          }}
                          className="inline-flex min-h-[36px] items-center rounded-full bg-white px-3 text-xs font-bold text-[var(--color-duo-blue-ink)] border border-[var(--color-duo-blue)]"
                        >
                          填入 AI 建议 {(packForSelected?.aiSuggestion ?? selectedDispute.aiSuggestion)?.ratio}%
                        </button>
                      )}
                    </span>
                  </label>
                  <p className="mt-2.5 text-xs leading-5 text-[var(--color-duo-eel)]" data-testid="arb-preview">
                    按此比例：退客户 <b>¥{previewCalc.refundYuan.toFixed(2)}</b> · 服务方实得 <b className="text-[var(--color-duo-green-ink)]">¥{previewCalc.netYuan.toFixed(2)}</b>（已扣平台费 ¥{previewCalc.platformYuan.toFixed(2)}）入钱包
                  </p>
                  <button
                    disabled={selectedDispute.source === "legacy" || packForSelected?.legacy === true}
                    onClick={() => setShowModal({ active: true, type: arbRatio >= 100 ? "refund" : "force_settle" })}
                    className="mt-3 w-full min-h-[44px] rounded-xl bg-[var(--color-duo-eel)] hover:bg-[var(--color-duo-wolf)] text-white py-2.5 text-xs font-semibold tracking-wide shadow-md transition duration-150 disabled:opacity-40"
                  >
                    按退 {arbRatio}% 裁决结案
                  </button>
                  {(selectedDispute.source === "legacy" || packForSelected?.legacy === true) && (
                    <p className="mt-2 text-center text-[11px] font-bold text-amber-700">历史记录（只读），不可裁决</p>
                  )}
                </div>
              </div>
            </div>
          ) : (
            <div className="border border-dashed border-[var(--color-duo-swan)] bg-[var(--color-duo-polar)] rounded-2xl p-12 text-center text-[var(--color-duo-wolf)] text-xs">
              <ShieldAlert className="w-6 h-6 text-[var(--color-duo-hare)] mx-auto mb-2.5" />
              请在左侧列表中任选一笔挂起的纠纷案宗进行细化调阅与判定。
            </div>
          )}
        </div>
      </div>

      {/* 模块7 证据灯箱 */}
      <LightboxShell open={!!lightboxUrl} onClose={() => setLightboxUrl(null)} label="证据大图" testId="admin-evidence-lightbox">
        {lightboxUrl && (
          <>
            {/* eslint-disable-next-line @next/next/no-img-element -- 存证图 */}
            <img src={lightboxUrl} alt="证据大图" className="max-h-[88dvh] max-w-full rounded-2xl object-contain shadow-2xl" />
          </>
        )}
      </LightboxShell>

      <ModalShell open={showModal.active && !!showModal.type} onClose={() => setShowModal({ active: false, type: null })} label="管理员裁决确认" panelClassName="max-w-md p-6 text-left">
            <h3 className="text-base font-bold text-[var(--color-duo-eel)] flex items-center gap-2">
              <AlertTriangle className="w-5 h-5 text-red-500" />
              触发最高管理员上帝裁决权？
            </h3>
            <p className="text-xs text-[var(--color-duo-wolf)] mt-2.5 leading-relaxed">您当前正在启动由平台总控介入的终极硬核分账判决。一旦确认执行：</p>
            <ul className="list-disc list-inside text-xs text-[var(--color-duo-wolf)] mt-2 space-y-1 bg-[var(--color-duo-polar)] p-3 rounded-lg border border-[var(--color-duo-swan)]">
              <li>资金将发生不可逆转的物理层面划扣。</li>
              <li>按退 {arbRatio}% 结算：退款 ¥{previewCalc.refundYuan.toFixed(2)} 给客户，服务方实得 ¥{previewCalc.netYuan.toFixed(2)} 入钱包（平台费 ¥{previewCalc.platformYuan.toFixed(2)}），与预览一致。</li>
              <li>全站相关的自动化订单流水流水线会自动增量更新。</li>
            </ul>
            <div className="mt-5 pt-3.5 border-t border-[var(--color-duo-swan)] flex items-center justify-end gap-3">
              <button
                disabled={isProcessing}
                onClick={() => setShowModal({ active: false, type: null })}
                className="px-4 py-2 text-xs font-medium text-[var(--color-duo-wolf)] hover:text-[var(--color-duo-eel)] border border-[var(--color-duo-swan)] hover:bg-[var(--color-duo-polar)] rounded-xl transition"
              >
                取消关闭
              </button>
              <button
                disabled={isProcessing}
                onClick={handleArbitrateAction}
                className={`px-4 py-2 text-xs font-semibold text-zinc-50 rounded-xl shadow-md transition flex items-center gap-1.5 ${
                  showModal.type === "refund" ? "bg-red-600 hover:bg-red-500" : "bg-emerald-600 hover:bg-emerald-500"
                }`}
              >
                {isProcessing && <RefreshCw className="w-3 h-3 animate-spin" />}
                签署最高判决指令 <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
      </ModalShell>
    </div>
  )
}
