"use client"

import { useState, useEffect, useRef, useCallback } from "react"
import { useRouter } from "next/navigation"
import { toast, updateToast } from "@/base/platform/toast";
import { Button } from "@/components/ui/button"
import { uploadPhotoWithRetry } from "@/lib/upload"
import type { VerificationStatus } from "@/lib/types"
import { validateIdCardNumber } from "@/base/safe/verification"
import { sanitizeAuthNext } from "@/lib/auth-next"
import { Shield, ShieldCheck, ShieldX, Clock, Upload, X, ChevronRight, Loader2, ArrowRight } from "lucide-react"
import StagedVerification from "./_components/StagedVerification"
import { PublicShellHeader } from "@/components/shared/PublicShell"
import { fireDuoConfetti } from "@/lib/duo-confetti"

function VerificationForm({
  status,
  rejectedReason,
  onSubmitted,
}: {
  status: VerificationStatus
  rejectedReason: string | null
  onSubmitted: () => void
}) {
  const router = useRouter()
  const [realName, setRealName] = useState("")
  const [idNumber, setIdNumber] = useState("")
  const [files, setFiles] = useState<File[]>([])
  const [previews, setPreviews] = useState<string[]>([])
  const [uploading, setUploading] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const selected = Array.from(e.target.files || [])
    setFiles((prev) => [...prev, ...selected])
    selected.forEach((f) => {
      const reader = new FileReader()
      reader.onloadend = () => {
        setPreviews((prev) => [...prev, reader.result as string])
      }
      reader.readAsDataURL(f)
    })
    if (fileInputRef.current) fileInputRef.current.value = ""
  }

  const removeFile = (idx: number) => {
    setFiles((prev) => prev.filter((_, i) => i !== idx))
    setPreviews((prev) => prev.filter((_, i) => i !== idx))
  }

  const idCheck = idNumber.trim() ? validateIdCardNumber(idNumber) : null

  const handleSubmit = async () => {
    if (!realName.trim() || !idNumber.trim()) {
      toast("请填写真实姓名和身份证号", "error")
      return
    }
    const chk = validateIdCardNumber(idNumber)
    if (!chk.valid) {
      toast(chk.reason ?? "身份证号不正确", "error")
      return
    }
    if (files.length === 0) {
      toast("请上传至少一张身份证或证书图片", "error")
      return
    }

    setUploading(true)
    const uploadedUrls: string[] = []

    for (let i = 0; i < files.length; i++) {
      const file = files[i]
      let retryToastId: number | undefined = undefined
      let attempts = 0
      const maxRetries = 3

      while (attempts <= maxRetries) {
        try {
          if (attempts > 0) {
            retryToastId = updateToast(retryToastId, `正在尝试重试第 ${attempts} 次...`, "info")
          }
          const url = await uploadPhotoWithRetry(file, "verification", maxRetries - attempts)
          uploadedUrls.push(url)
          if (attempts > 0) {
            retryToastId = updateToast(retryToastId, `第 ${i + 1} 张图片上传成功`, "success")
          }
          break
        } catch {
          attempts++
          if (attempts > maxRetries) {
            retryToastId = updateToast(retryToastId, `第 ${i + 1} 张图片上传失败，请重试`, "error")
            setUploading(false)
            return
          }
          retryToastId = updateToast(retryToastId, `上传失败，正在重试第 ${attempts} 次...`, "info")
          await new Promise((r) => setTimeout(r, Math.pow(2, attempts) * 1000))
        }
      }
    }

    try {
      const res = await fetch("/api/verification/submit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ realName: realName.trim(), idNumber: idNumber.trim(), certificates: uploadedUrls }),
      })
      const data = await res.json()
      if (!res.ok) {
        toast(data.error || "提交失败", "error")
        setUploading(false)
        return
      }
      toast("资料已提交审核！", "success")
      onSubmitted()
      router.refresh()
    } catch {
      toast("网络错误，请稍后重试", "error")
    } finally {
      setUploading(false)
    }
  }

  return (
    <div className="space-y-6">
      {status === "rejected" && rejectedReason && (
        <div className="rounded-xl border border-[var(--color-duo-red)]/30 bg-[var(--color-duo-red-mist)] px-5 py-4">
          <div className="flex items-start gap-3">
            <ShieldX className="mt-0.5 size-5 shrink-0 text-red-400" />
            <div>
              <p className="text-sm font-semibold text-[var(--color-duo-red-dark)]">审核未通过</p>
              <p className="mt-0.5 text-sm text-[var(--color-duo-red-dark)]/80">{rejectedReason}</p>
            </div>
          </div>
        </div>
      )}

      <div>
        <label htmlFor="verify-realname" className="mb-1.5 block text-xs font-semibold text-[var(--color-duo-wolf)]">
          真实姓名
        </label>
        <input
          id="verify-realname"
          type="text"
          value={realName}
          onChange={(e) => setRealName(e.target.value)}
          placeholder="请输入与身份证一致的姓名"
          className="w-full rounded-xl border border-[var(--color-duo-swan)] bg-white px-4 py-2.5 text-base text-[var(--color-duo-eel)] placeholder:text-[var(--color-duo-hare)] focus:border-[var(--color-duo-blue)] focus:outline-none focus:ring-1 focus:ring-[var(--color-duo-blue)]"
        />
      </div>

      <div>
        <label htmlFor="verify-idnumber" className="mb-1.5 block text-xs font-semibold text-[var(--color-duo-wolf)]">
          身份证号
        </label>
        <input
          id="verify-idnumber"
          type="text"
          value={idNumber}
          onChange={(e) => setIdNumber(e.target.value)}
          placeholder="请输入18位公民身份证号码"
          maxLength={18}
          aria-invalid={!!idCheck && !idCheck.valid}
          className={`w-full rounded-xl border bg-white px-4 py-2.5 text-base text-[var(--color-duo-eel)] placeholder:text-[var(--color-duo-hare)] focus:outline-none focus:ring-1 ${
            idCheck && !idCheck.valid
              ? "border-[var(--color-duo-red)] focus:border-[var(--color-duo-red)] focus:ring-[var(--color-duo-red)]"
              : "border-[var(--color-duo-swan)] focus:border-[var(--color-duo-blue)] focus:ring-[var(--color-duo-blue)]"
          }`}
        />
        {idCheck && !idCheck.valid && (
          <p className="mt-1.5 text-xs font-bold text-[var(--color-duo-red-dark)]" role="alert">
            {idCheck.reason}
          </p>
        )}
      </div>

      <div>
        <label htmlFor="verify-cert-files" className="mb-1.5 block text-xs font-semibold text-[var(--color-duo-wolf)]">
          身份证正反面 / 技能证书
        </label>
        <div className="grid grid-cols-3 gap-3">
          {previews.map((preview, idx) => (
            <div key={idx} className="relative aspect-[3/2] overflow-hidden rounded-xl border border-[var(--color-duo-swan)]">
              {/* data: 预览 next/image 不支持（见 ProofCamera 同款），原生 img */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={preview} alt={`证书 ${idx + 1}`} className="h-full w-full object-cover" />
              <button
                type="button"
                onClick={() => removeFile(idx)}
                className="absolute right-1 top-1 flex size-5 items-center justify-center rounded-full bg-black/50 text-white"
                aria-label={`移除证书 ${idx + 1}`}
              >
                <X className="size-3" />
              </button>
            </div>
          ))}
          {previews.length < 5 && (
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="flex aspect-[3/2] items-center justify-center rounded-xl border-2 border-dashed border-[var(--color-duo-swan)] text-[var(--color-duo-hare)] transition-colors hover:border-[var(--color-duo-blue)] hover:text-[var(--color-duo-blue-ink)]"
              aria-label="上传证书图片"
            >
              <Upload className="size-5" />
            </button>
          )}
        </div>
        <input
          ref={fileInputRef}
          id="verify-cert-files"
          type="file"
          accept="image/*"
          multiple
          aria-label="选择证书图片文件"
          onChange={handleFileChange}
          className="hidden"
        />
        <p className="mt-1.5 text-xs text-[var(--color-duo-hare)]">
          支持 JPG / PNG 格式，最多 5 张
        </p>
      </div>

      <Button
        onClick={handleSubmit}
        disabled={uploading}
        className="min-h-[48px] w-full rounded-2xl bg-[var(--color-duo-green)] text-sm font-bold text-neutral-900 shadow-sm hover:brightness-105 disabled:opacity-50"
      >
        {uploading ? (
          <>
            <Loader2 className="mr-2 size-4 animate-spin" />
            上传中...
          </>
        ) : (
          <>
            提交审核 <ChevronRight className="ml-1 size-4" />
          </>
        )}
      </Button>
    </div>
  )
}

export default function VerificationPage() {
  const router = useRouter()
  const [status, setStatus] = useState<VerificationStatus | null>(null)
  const [rejectedReason, setRejectedReason] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  // P2-b wizard 进度（读口可用时启用；503 回落旧单表）。
  const [stage, setStage] = useState<{ phoneDone: boolean; idDone: boolean; faceDone: boolean } | null>(null)
  const [maskedName, setMaskedName] = useState<string | null>(null)
  const [maskedIdNumber, setMaskedIdNumber] = useState<string | null>(null)
  const [submittedAt, setSubmittedAt] = useState<string | null>(null)
  // 批14 克制庆祝：实名首次通过瞬间轻盈彩带（同会话仅一次，尊重 reduced-motion）
  const celebratedRef = useRef(false)
  useEffect(() => {
    if (status !== "approved" || celebratedRef.current) return
    celebratedRef.current = true
    try {
      if (!sessionStorage.getItem("duo-confetti-verified")) {
        fireDuoConfetti()
        sessionStorage.setItem("duo-confetti-verified", "1")
      }
    } catch {
      fireDuoConfetti()
    }
  }, [status])
  // 模块1 全链路回跳：读取并消毒 next（复用 sanitizeAuthNext 防开放重定向）。
  const [nextPath, setNextPath] = useState<string | null>(null)
  useEffect(() => {
    queueMicrotask(() => {
      try {
        setNextPath(sanitizeAuthNext(new URLSearchParams(window.location.search).get("next")));
      } catch {
        setNextPath(null);
      }
    });
  }, []);

  const fetchStatus = useCallback(async () => {
    setLoading(true)
    try {
      const staged = await fetch("/api/verification/status")
      if (staged.ok) {
        const d = (await staged.json()) as {
          status?: VerificationStatus;
          rejectedReason?: string | null;
          phoneDone?: boolean;
          idDone?: boolean;
          faceDone?: boolean;
          maskedName?: string | null;
          maskedIdNumber?: string | null;
          submittedAt?: string | null;
        }
        setStatus(d.status || "unverified")
        setRejectedReason(d.rejectedReason || null)
        setStage({ phoneDone: !!d.phoneDone, idDone: !!d.idDone, faceDone: !!d.faceDone })
        setMaskedName(d.maskedName ?? null)
        setMaskedIdNumber(d.maskedIdNumber ?? null)
        setSubmittedAt(d.submittedAt ?? null)
        setLoading(false)
        return
      }
    } catch {
      /* 读口异常回落旧口 */
    }
    try {
      const res = await fetch("/api/profile")
      const data = await res.json()
      const profile = data.user
      setStatus(profile.verification_status || "unverified")
      setRejectedReason(profile.verification_rejected_reason || null)
      setStage(null)
    } catch {
      toast("加载用户信息失败", "error")
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    const init = async () => {
      await fetchStatus()
    }
    init()
  }, [fetchStatus])

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[var(--color-duo-polar)]">
        <Loader2 className="size-8 animate-spin text-[var(--color-duo-hare)]" />
      </div>
    )
  }

  return (
    <div className="flex min-h-screen items-start justify-center bg-[var(--color-duo-polar)] px-4 py-12">
      <div className="w-full max-w-lg">
        <PublicShellHeader className="mb-6" />
        {status === "approved" ? (
          <div className="text-center">
            <div className="mx-auto mb-4 flex size-20 items-center justify-center rounded-full bg-[var(--color-duo-polar)]">
              <ShieldCheck className="size-10 text-[var(--color-duo-green-ink)]" />
            </div>
            <h1 className="text-2xl font-bold text-[var(--color-duo-eel)]">
              恭喜！您已通过实名身份认证
            </h1>
            <p className="mt-2 text-sm text-[var(--color-duo-wolf)]">
              您的账户已获得完整信用授信，现在可以正常接单了
            </p>
            <Button
              onClick={() => router.push(nextPath ?? "/profile")}
              data-testid="verify-back-next"
              className="mt-8 min-h-[48px] rounded-2xl bg-[var(--color-duo-green)] px-5 font-bold text-neutral-900 shadow-sm hover:brightness-105"
            >
              {nextPath ? "实名已通过 · 返回继续刚才的操作" : "返回个人中心"} <ArrowRight className="ml-1 size-4" />
            </Button>
          </div>
        ) : status === "pending" && !(stage && !(stage.phoneDone && stage.idDone && stage.faceDone)) ? (
          <div className="text-center">
            <div className="mx-auto mb-4 flex size-20 items-center justify-center rounded-full bg-[var(--color-duo-yellow)]/20">
              <Clock className="size-10 text-[var(--color-duo-yellow-dark)]" />
            </div>
            <h1 className="text-2xl font-bold text-[var(--color-duo-eel)]">
              资料核验中
            </h1>
            <p className="mt-2 text-sm text-[var(--color-duo-wolf)]">
              剩余步骤完成后系统自动通过，无需等待人工
            </p>
            <div className="mt-8 flex items-center justify-center gap-1">
              <span className="flex size-2 rounded-full bg-[var(--color-duo-yellow)]" />
              <span className="flex size-2 animate-pulse rounded-full bg-[var(--color-duo-yellow)]" />
              <span className="flex size-2 animate-pulse rounded-full bg-[var(--color-duo-yellow)]" style={{ animationDelay: "0.3s" }} />
              <span className="flex size-2 animate-pulse rounded-full bg-[var(--color-duo-yellow)]" style={{ animationDelay: "0.6s" }} />
            </div>

            <div className="mt-6 rounded-xl border border-[var(--color-duo-swan)] bg-white p-6 text-left">
              <h3 className="text-sm font-semibold text-[var(--color-duo-wolf)]">已提交信息</h3>
              <div className="mt-3 space-y-2 text-sm text-[var(--color-duo-wolf)]">
                <div className="flex justify-between">
                  <span>审核状态</span>
                  <span className="font-medium text-[var(--color-duo-yellow-ink)]">审核中</span>
                </div>
                <div className="flex justify-between">
                  <span>提交时间</span>
                  <span className="font-medium text-[var(--color-duo-wolf)]">
                    {submittedAt ? new Date(submittedAt).toLocaleString() : "—"}
                  </span>
                </div>
                {maskedName && (
                  <div className="flex justify-between">
                    <span>已提交姓名</span>
                    <span className="font-medium text-[var(--color-duo-wolf)]">{maskedName}</span>
                  </div>
                )}
              </div>
            </div>

            <Button
              variant="outline"
              onClick={() => router.push(nextPath ?? "/")}
              data-testid="verify-pending-back"
              className="mt-6 min-h-[44px] rounded-2xl px-4"
            >
              {nextPath ? "返回继续刚才的操作" : "返回工作台"}
            </Button>
          </div>
        ) : (
          <div>
            <div className="mb-8 text-center">
              <div className="mx-auto mb-3 flex size-12 items-center justify-center rounded-2xl bg-[var(--color-duo-blue)] shadow-sm">
                <Shield className="size-6 text-white" />
              </div>
              <h1 className="text-2xl font-bold text-[var(--color-duo-eel)]">实名身份认证</h1>
              <p className="mt-1 text-sm text-[var(--color-duo-wolf)]">
                {status === "rejected"
                  ? "请根据审核意见修改后重新提交"
                  : status === "pending"
                    ? "资料核验中，还差最后步骤即可自动通过"
                    : "完成认证后即可接单并获得平台担保交易服务"}
              </p>
            </div>

            <div className="rounded-2xl border border-[var(--color-duo-swan)] bg-white p-6 shadow-sm">
              {stage ? (
                <>
                  {status === "rejected" && rejectedReason && (
                    <div className="mb-4 rounded-xl border border-[var(--color-duo-red)]/30 bg-[var(--color-duo-red-mist)] px-5 py-4">
                      <p className="text-sm font-semibold text-[var(--color-duo-red-dark)]">核验未通过</p>
                      <p className="mt-0.5 text-sm text-[var(--color-duo-red-dark)]/80">{rejectedReason}</p>
                    </div>
                  )}
                  <StagedVerification
                    nextPath={nextPath}
                    stage={{
                      phoneDone: stage.phoneDone,
                      idDone: stage.idDone,
                      faceDone: stage.faceDone,
                      // approved 分支走专属视图，此处恒 false（类型收窄实证）。
                      approved: false,
                      maskedName,
                      maskedIdNumber,
                    }}
                    onChanged={fetchStatus}
                  />
                </>
              ) : (
                <VerificationForm
                  status={status || "unverified"}
                  rejectedReason={rejectedReason}
                  onSubmitted={fetchStatus}
                />
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
