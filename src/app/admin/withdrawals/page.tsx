"use client"

import React, { useState, useEffect, useCallback } from "react"
import { toast, updateToast } from "@/base/platform/toast";
import { Wallet, Landmark, CheckCircle, XCircle, RefreshCw, ShieldCheck, AlertCircle, ArrowUpRight } from "lucide-react"

interface WithdrawalItem {
  id: string
  provider_id: string
  amount: number
  channel: string
  account_info: string
  status: "pending" | "approved" | "rejected"
  created_at: string
  credit_score?: number | null
  openDisputeCount?: number
  profiles?: {
    full_name?: string
    name?: string
    email: string
    credit_score?: number
  }
}

/** 模块10 提现智能风控标记（确定性规则：金额门槛/信用分/未决争议）。 */
function withdrawRiskOf(w: WithdrawalItem): { level: "low" | "high"; label: string; reasons: string[] } {
  const reasons: string[] = []
  if (w.amount >= 1000) reasons.push(`金额 ¥${w.amount.toFixed(2)} 达大额门槛`)
  const credit = w.credit_score ?? w.profiles?.credit_score ?? null
  if (credit != null && credit < 60) reasons.push(`信用分 ${credit} 偏低`)
  if ((w.openDisputeCount ?? 0) > 0) reasons.push(`名下 ${w.openDisputeCount} 笔未决争议`)
  return reasons.length > 0
    ? { level: "high", label: "高额/异常单（建议仔细复核）", reasons }
    : { level: "low", label: "低风险常规单（可一键快捷批）", reasons }
}

export default function AdminWithdrawalsWorkspace() {
  const [requests, setRequests] = useState<WithdrawalItem[]>([])
  const [selectedItem, setSelectedItem] = useState<WithdrawalItem | null>(null)
  const [isLoading, setIsLoading] = useState<boolean>(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [isProcessing, setIsProcessing] = useState<boolean>(false)
  // 模块7 对账字段：打款流水号/备注（批准回传）、驳回理由（驳回必填）
  const [payoutRef, setPayoutRef] = useState("")
  const [payoutRemark, setPayoutRemark] = useState("")
  const [rejectReason, setRejectReason] = useState("")

  const fetchRequests = useCallback(async () => {
    setIsLoading(true)
    setLoadError(null)
    try {
      const response = await fetch("/api/admin/withdraw/list")
      if (response.ok) {
        const data = await response.json()
        setRequests(data)
      } else {
        // 后端异常必须如实暴露：空态 + 错误重试，严禁注入假单掩盖故障。
        setRequests([])
        setLoadError(`提现队列加载失败（${response.status}），请重试`)
      }
    } catch (e) {
      console.error(e)
      setRequests([])
      setLoadError("网络错误，提现队列加载失败，请重试")
    } finally {
      setIsLoading(false)
    }
  }, [])

  useEffect(() => {
    const init = async () => {
      await fetchRequests()
    }
    init()
  }, [fetchRequests])

  // 模块10 低风险一键快捷批（仍走同一审核接口真实落库；高风险行不渲染此入口）
  const quickApprove = async (item: WithdrawalItem) => {
    try {
      const response = await fetch("/api/admin/withdraw/review", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ requestId: item.id, action: "approve" }),
      })
      const result = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(result.error || "快捷批失败")
      toast("低风险单已快捷批准打款", "success")
      setRequests((prev) => prev.filter((x) => x.id !== item.id))
      if (selectedItem?.id === item.id) setSelectedItem(null)
    } catch (e) {
      toast(e instanceof Error ? e.message : "快捷批失败", "error")
    }
  }

  const handleReviewAction = async (action: "approve" | "reject") => {
    if (!selectedItem) return
    if (action === "reject" && !rejectReason.trim()) {
      toast("驳回时必须填写具体理由", "error")
      return
    }
    setIsProcessing(true)
    const toastId = toast(`财务流水清算中 [${action.toUpperCase()}]...`, "info")

    try {
      const response = await fetch("/api/admin/withdraw/review", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          requestId: selectedItem.id,
          action,
          payoutRef: action === "approve" ? payoutRef.trim() : undefined,
          payoutRemark: action === "approve" ? payoutRemark.trim() : undefined,
          rejectReason: action === "reject" ? rejectReason.trim() : undefined,
        }),
      })

      const result = await response.json()
      if (!response.ok) throw new Error(result.error || "Review operation declined.")

      updateToast(
        toastId,
        action === "approve"
          ? "打款清算成功，扣款状态永久生效"
          : "拒绝成功，冻结金额已原路返还师傅钱包",
        "success",
      )
      setRequests((prev) => prev.filter((item) => item.id !== selectedItem.id))
      setSelectedItem(null)
      setPayoutRef("")
      setPayoutRemark("")
      setRejectReason("")
    } catch (error: unknown) {
      updateToast(toastId, `决议中断: ${error instanceof Error ? error.message : String(error)}`, "error")
    } finally {
      setIsProcessing(false)
    }
  }

  return (
    <div className="space-y-4 font-sans">
      <div className="flex items-center justify-between border-b border-[var(--color-duo-swan)] pb-5 mb-6">
        <div className="flex items-center gap-3">
          <div className="p-2.5 bg-emerald-500/10 border border-emerald-500/20 text-emerald-700 rounded-xl">
            <Wallet className="w-6 h-6" />
          </div>
          <div>
            <h1 className="text-xl font-bold tracking-tight">财务清算与提现控制台</h1>
            <p className="text-xs text-[var(--color-duo-wolf)] mt-0.5">面向全站服务商的资金核销与出账总线 · 具备高严谨防双花资产校验机制</p>
          </div>
        </div>
        <button
          onClick={fetchRequests}
          className="p-2 text-[var(--color-duo-wolf)] hover:text-[var(--color-duo-eel)] border border-[var(--color-duo-swan)] rounded-xl hover:bg-[var(--color-duo-polar)] transition flex items-center gap-1.5 text-xs"
        >
          <RefreshCw className="w-3.5 h-3.5" /> 刷新申请单
        </button>
      </div>

      <div className="block lg:flex lg:gap-6">
        <div className="w-full lg:w-7/12 mb-6 lg:mb-0">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-[var(--color-duo-wolf)] mb-3">
            待处理提现队列 ({requests.length})
          </h2>

          {isLoading ? (
            <div className="border border-[var(--color-duo-swan)] bg-white rounded-2xl p-12 text-center text-[var(--color-duo-wolf)] text-sm">
              <RefreshCw className="w-5 h-5 animate-spin mx-auto mb-3 text-[var(--color-duo-hare)]" />
              正在检索全站冻结中提现单据档案...
            </div>
          ) : loadError ? (
            <div className="border border-rose-200 bg-rose-50 rounded-2xl p-12 text-center text-sm">
              <p className="text-rose-700">{loadError}</p>
              <button
                type="button"
                onClick={fetchRequests}
                className="mt-4 rounded-xl bg-rose-600 px-4 py-2 text-sm font-bold text-white hover:bg-rose-500"
              >
                重新加载
              </button>
            </div>
          ) : requests.length === 0 ? (
            <div className="border border-[var(--color-duo-swan)] bg-white rounded-2xl p-12 text-center text-[var(--color-duo-wolf)] text-sm">
              <ShieldCheck className="w-8 h-8 text-emerald-500 mx-auto mb-3" />
              全站提现队列已完全出账核销，目前清算总线无任何堆积负债。
            </div>
          ) : (
            <div className="space-y-3">
              {requests.map((item) => (
                <div
                  key={item.id}
                  onClick={() => setSelectedItem(item)}
                  className={`p-5 rounded-2xl border transition-all cursor-pointer text-left ${
                    selectedItem?.id === item.id
                      ? "bg-white border-[var(--color-duo-swan)] ring-1 ring-[var(--color-duo-swan)]"
                      : "bg-white border-[var(--color-duo-swan)] hover:bg-[var(--color-duo-polar)]"
                  }`}
                >
                  <div className="flex items-start justify-between mb-2">
                    <span className="text-xs font-mono px-2 py-0.5 rounded bg-[var(--color-duo-swan)] text-[var(--color-duo-wolf)] border border-[var(--color-duo-swan)]">
                      ID: {item.id}
                    </span>
                    <span className="text-base font-bold text-emerald-700 font-mono">
                      ¥{item.amount.toFixed(2)}
                    </span>
                  </div>
                  <div className="text-sm font-medium text-[var(--color-duo-eel)]">
                    {(item.profiles?.name || item.profiles?.full_name) || "未知服务商"}
                    <span className="text-xs text-[var(--color-duo-wolf)] ml-2">({item.profiles?.email})</span>
                  </div>
                  {(() => {
                    const risk = withdrawRiskOf(item)
                    return (
                      <p className="mt-1.5 flex flex-wrap items-center gap-1.5" data-testid="withdraw-risk-tag">
                        <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-bold ${risk.level === "low" ? "bg-emerald-100 text-emerald-800" : "bg-amber-100 text-amber-800"}`}>
                          {risk.level === "low" ? "🟢" : "🟠"} {risk.label}
                        </span>
                        {risk.reasons.length > 0 && <span className="text-[11px] text-[var(--color-duo-wolf)]">{risk.reasons.join(" · ")}</span>}
                        {risk.level === "low" && (
                          <button
                            type="button"
                            data-testid="withdraw-quick-approve"
                            onClick={(e) => { e.stopPropagation(); void quickApprove(item) }}
                            className="inline-flex min-h-[32px] items-center rounded-full bg-emerald-600 px-2.5 text-[11px] font-bold text-white"
                          >
                            一键快捷批
                          </button>
                        )}
                      </p>
                    )
                  })()}
                  <div className="mt-3 pt-3 border-t border-[var(--color-duo-swan)] flex items-center justify-between text-xs text-[var(--color-duo-wolf)]">
                    <span className="flex items-center gap-1">
                      <Landmark className="w-3 h-3 text-[var(--color-duo-wolf)]" /> {item.channel}
                    </span>
                    <span>申请于: {new Date(item.created_at).toLocaleString()}</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="w-full lg:w-5/12">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-[var(--color-duo-wolf)] mb-3">
            出账审查决议装甲板
          </h2>

          {selectedItem ? (
            <div className="border border-[var(--color-duo-swan)] bg-white rounded-2xl p-5 sticky top-6">
              <div className="mb-4">
                <span className="text-xs uppercase font-bold bg-emerald-500/10 text-emerald-700 px-2 py-0.5 rounded border border-emerald-500/20">
                  当前审查账单
                </span>
                <div className="text-2xl font-black text-[var(--color-duo-eel)] font-mono mt-3 text-emerald-700">
                  ¥{selectedItem.amount.toFixed(2)}
                </div>
              </div>

              <div className="bg-[var(--color-duo-polar)] rounded-xl p-4 border border-[var(--color-duo-swan)] mb-5 space-y-3 text-xs">
                <div>
                  <span className="text-[var(--color-duo-wolf)] block mb-0.5">服务商主体：</span>
                  <p className="text-[var(--color-duo-eel)] font-medium">{(selectedItem.profiles?.name || selectedItem.profiles?.full_name)}</p>
                </div>
                <div>
                  <span className="text-[var(--color-duo-wolf)] block mb-0.5">收款渠道：</span>
                  <p className="text-[var(--color-duo-eel)] font-mono">{selectedItem.channel}</p>
                </div>
                <div>
                  <span className="text-[var(--color-duo-wolf)] block mb-0.5">物理放款账号详情：</span>
                  <p className="text-[var(--color-duo-eel)] bg-white p-2.5 rounded border border-[var(--color-duo-swan)] font-mono text-[var(--color-duo-eel)]">
                    {selectedItem.account_info}
                  </p>
                </div>
              </div>

              {/* 模块7 对账录入：打款流水号/备注随批准回传服务方，驳回理由必填随通知下发 */}
              <div className="space-y-3 mb-5">
                <label className="block text-xs font-medium text-[var(--color-duo-wolf)]">
                  打款流水号（批准时回传给服务方对账）
                  <input
                    data-testid="withdraw-payout-ref"
                    value={payoutRef}
                    onChange={(e) => setPayoutRef(e.target.value)}
                    placeholder="如支付宝转账单号 / 银行回单号"
                    className="mt-1 min-h-[44px] w-full rounded-xl border border-[var(--color-duo-swan)] bg-white px-3 text-sm text-[var(--color-duo-eel)] outline-none focus:border-[var(--color-duo-blue)]"
                  />
                </label>
                <label className="block text-xs font-medium text-[var(--color-duo-wolf)]">
                  打款备注（可选）
                  <input
                    data-testid="withdraw-payout-remark"
                    value={payoutRemark}
                    onChange={(e) => setPayoutRemark(e.target.value)}
                    placeholder="如：已通过支付宝代付"
                    className="mt-1 min-h-[44px] w-full rounded-xl border border-[var(--color-duo-swan)] bg-white px-3 text-sm text-[var(--color-duo-eel)] outline-none focus:border-[var(--color-duo-blue)]"
                  />
                </label>
                <label className="block text-xs font-medium text-[var(--color-duo-wolf)]">
                  驳回理由（驳回时必填，将通知服务方）
                  <input
                    data-testid="withdraw-reject-reason"
                    value={rejectReason}
                    onChange={(e) => setRejectReason(e.target.value)}
                    placeholder="如：收款账号与实名信息不一致，请核对后重提"
                    className="mt-1 min-h-[44px] w-full rounded-xl border border-[var(--color-duo-swan)] bg-white px-3 text-sm text-[var(--color-duo-eel)] outline-none focus:border-[var(--color-duo-blue)]"
                  />
                </label>
              </div>

              <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl flex gap-2.5 mb-5 text-xs text-amber-800 leading-relaxed">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <div>
                  审批提示：执行 [批准打款] 代表您已在线下或通过三方自动化代付网关成功打款。若选择 [拒绝申请]，冻结金额将原路全额无损退回服务商钱包。
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <button
                  disabled={isProcessing}
                  onClick={() => handleReviewAction("reject")}
                  className="min-h-[44px] rounded-xl border border-red-200 bg-white hover:bg-red-50 text-red-700 py-2.5 text-xs font-semibold transition flex items-center justify-center gap-1.5"
                >
                  <XCircle className="w-4 h-4" /> 拒绝提现并退款
                </button>
                <button
                  disabled={isProcessing}
                  onClick={() => handleReviewAction("approve")}
                  className="rounded-xl bg-emerald-600 hover:bg-emerald-500 text-zinc-50 py-2.5 text-xs font-semibold shadow-lg shadow-emerald-200/50 transition flex items-center justify-center gap-1.5"
                >
                  <CheckCircle className="w-4 h-4" /> 确认打款已核销 <ArrowUpRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          ) : (
            <div className="border border-dashed border-[var(--color-duo-swan)] bg-[var(--color-duo-polar)] rounded-2xl p-12 text-center text-[var(--color-duo-wolf)] text-xs">
              <Wallet className="w-6 h-6 text-[var(--color-duo-hare)] mx-auto mb-2.5" />
              请在左侧列表中任选一笔挂起的提现申请单进行物理账目审查。
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
