"use client"

import React, { useState, useEffect, useCallback } from "react"
import { toast, updateToast } from "@/base/platform/toast";
import { ShieldAlert, Scale, CheckCircle2, AlertTriangle, ArrowRight, RefreshCw, Image as ImageIcon } from "lucide-react"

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
  status: "pending" | "refunded" | "force_settled" | "OPEN" | "RESOLVED" | "REJECTED" | "PENDING_REVIEW"
  created_at: string
  demand_title?: string
  demand_price?: number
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
            ? { disputeId: selectedDispute.id, action: showModal.type === "refund" ? "refund" : "force_settle" }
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
                {selectedDispute.responderEvidence != null && (
                  <p className="mt-2 text-xs leading-relaxed text-[var(--color-duo-eel)]">
                    对方反证：{typeof selectedDispute.responderEvidence === "string" ? selectedDispute.responderEvidence : JSON.stringify(selectedDispute.responderEvidence).slice(0, 300)}
                  </p>
                )}
                <div className="mt-4 pt-3.5 border-t border-[var(--color-duo-swan)]">
                  <h5 className="text-xs font-medium text-[var(--color-duo-wolf)] mb-2 flex items-center gap-1">
                    <ImageIcon className="w-3.5 h-3.5" /> 双端履约及现场证据链 (0)
                  </h5>
                  <div className="flex gap-2">
                    <div className="w-16 h-16 border border-dashed border-[var(--color-duo-swan)] bg-white rounded-lg flex items-center justify-center text-xs text-[var(--color-duo-hare)]">
                      无图证
                    </div>
                  </div>
                </div>
              </div>

              <div className="space-y-3">
                <div className="p-3.5 bg-[var(--color-duo-polar)] border border-[var(--color-duo-swan)] rounded-xl text-center">
                  <p className="text-xs text-[var(--color-duo-wolf)] mb-2.5">此操作将撤销托管池资金，原路全额退款给下单客户</p>
                  <button
                    onClick={() => setShowModal({ active: true, type: "refund" })}
                    className="w-full rounded-xl bg-red-600 hover:bg-red-500 text-zinc-50 py-2.5 text-xs font-semibold tracking-wide shadow-lg shadow-red-200/50 transition duration-150"
                  >
                    判定 A：全额退款给客户
                  </button>
                </div>

                <div className="p-3.5 bg-[var(--color-duo-polar)] border border-[var(--color-duo-swan)] rounded-xl text-center">
                  <p className="text-xs text-[var(--color-duo-wolf)] mb-2.5">此操作将强行完成分账，按 90% 划拨给服务商师傅钱包</p>
                  <button
                    onClick={() => setShowModal({ active: true, type: "force_settle" })}
                    className="w-full rounded-xl bg-emerald-600 hover:bg-emerald-500 text-zinc-50 py-2.5 text-xs font-semibold tracking-wide shadow-lg shadow-emerald-200/50 transition duration-150"
                  >
                    判定 B：强行结算放款给师傅
                  </button>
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

      {showModal.active && showModal.type && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm transition-all">
          <div className="w-full max-w-md rounded-2xl border border-[var(--color-duo-swan)] bg-white p-6 text-left shadow-2xl mx-4">
            <h3 className="text-base font-bold text-[var(--color-duo-eel)] flex items-center gap-2">
              <AlertTriangle className="w-5 h-5 text-red-500" />
              触发最高管理员上帝裁决权？
            </h3>
            <p className="text-xs text-[var(--color-duo-wolf)] mt-2.5 leading-relaxed">您当前正在启动由平台总控介入的终极硬核分账判决。一旦确认执行：</p>
            <ul className="list-disc list-inside text-xs text-[var(--color-duo-wolf)] mt-2 space-y-1 bg-[var(--color-duo-polar)] p-3 rounded-lg border border-[var(--color-duo-swan)]">
              <li>资金将发生不可逆转的物理层面划扣。</li>
              <li>{showModal.type === "refund" ? "客户将重新获得全部工单款项。" : "师傅将按照 90% 的比例获得最终结款报酬。"}</li>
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
          </div>
        </div>
      )}
    </div>
  )
}
