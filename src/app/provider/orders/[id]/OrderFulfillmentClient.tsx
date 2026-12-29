"use client"

import Image from "next/image"
import React, { useState, useEffect, useRef } from "react"
import dynamic from "next/dynamic"
import { toast } from "@/base/platform/toast";
import { Skeleton } from "@/components/ui/Skeleton"
import { useFulfillmentMutation } from "@/hooks/useFulfillmentMutation"
import { getBrowserSupabase } from "@/lib/supabase-browser"
import GuardStrip from "@/components/guard/GuardStrip"
import { uploadPhotoWithRetry } from "@/lib/upload"
import EldercareArrivalHealthCheck from "@/components/workspace/EldercareArrivalHealthCheck"
import { isEldercareCompanionOrder } from "@/base/contracts/eldercare-arrival"
import type { GeoPoint, MapDot } from "@/base/geo/mapConfig"

const MapWithNoSSR = dynamic(() => import("@/components/shared/MapView"), {
  ssr: false,
  loading: () => <Skeleton className="h-64 w-full" />,
})

export interface DemandDetail {
  id: string
  title: string
  price: number
  status: "ASSIGNED" | "DEPARTED" | "ARRIVED" | "STARTED" | "COMPLETED" | "settled"
  latitude: number
  longitude: number
  client_name?: string
  client_phone?: string
  address?: string
  certificate_images?: string[]
}

interface OrderFulfillmentClientProps {
  initialDemand: DemandDetail
  providerId: string
}

const STATUS_MAP = {
  ASSIGNED: { label: "已接单", next: "DEPARTED", btnText: "确认接单" },
  DEPARTED: { label: "已出发", next: "ARRIVED", btnText: "我已出发" },
  ARRIVED: { label: "已到现场", next: "STARTED", btnText: "到达现场" },
  STARTED: { label: "施工中", next: "COMPLETED", btnText: "我干完了，提交验收" },
  COMPLETED: { label: "已完工", next: null, btnText: "服务已结束" },
  // 放款 settled 终态 + 未知态 fallback（防历史大小写漂移导致渲染崩溃）
  settled: { label: "已结算", next: null, btnText: "服务已结算" },
}

/** 第5刀参数对齐：到场推进时附当前定位（取不到则 null，服务端按无定位核验口径处理）。 */
function getCurrentPositionSafe(): Promise<{ lat: number; lng: number } | null> {
  return new Promise((resolve) => {
    if (typeof navigator === "undefined" || !navigator.geolocation) return resolve(null)
    const timer = setTimeout(() => resolve(null), 5000)
    navigator.geolocation.getCurrentPosition(
      (pos) => { clearTimeout(timer); resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude }) },
      () => { clearTimeout(timer); resolve(null) },
      { timeout: 5000, maximumAge: 60000 },
    )
  })
}

type StatusConfig = { label: string; next: string | null; btnText: string }
const STATUS_FALLBACK: StatusConfig = { label: "未知状态", next: null, btnText: "状态同步中，请下拉刷新" } as const

export default function OrderFulfillmentClient({
  initialDemand,
  providerId,
}: OrderFulfillmentClientProps) {
  const [demand, setDemand] = useState<DemandDetail>(initialDemand)
  const demandStatusRef = useRef(demand.status)
  useEffect(() => { demandStatusRef.current = demand.status }, [demand.status])
  const [loading, setLoading] = useState(false)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [uploadedImages, setUploadedImages] = useState<string[]>(demand.certificate_images || [])
  const [uploading, setUploading] = useState(false)
  const [arrivalCode, setArrivalCode] = useState("")
  const [elderHealth, setElderHealth] = useState<{ confirmed: boolean; photoUrl: string | null }>({ confirmed: false, photoUrl: null })
  const [isPressing, setIsPressing] = useState(false)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const duration = 1500

  const { execute: executeStatusTransition } = useFulfillmentMutation(
    `status_${demand.id}`,
    async (data: unknown) => {
      const { nextStatus, imageUrls, latitude, longitude, arrivalCode: code4, eldercareHealthConfirmed, eldercareArrivalPhotoUrl } =
        data as { nextStatus: string; imageUrls: string[]; latitude?: number; longitude?: number; arrivalCode?: string; eldercareHealthConfirmed?: boolean; eldercareArrivalPhotoUrl?: string }
      const res = await fetch(`/api/demands/${demand.id}/status`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ nextStatus, providerId, imageUrls, latitude, longitude, arrivalCode: code4, eldercareHealthConfirmed, eldercareArrivalPhotoUrl }),
      })
      const json = await res.json()
      if (!res.ok || !json.success) {
        throw new Error(json.error || "状态更新失败")
      }
      return json
    },
  )

  const currentConfig: StatusConfig =
    (STATUS_MAP as Record<string, StatusConfig>)[demand.status] ?? STATUS_FALLBACK
  const isMissingCertificates = demand.status === "STARTED" && uploadedImages.length < 2
  // 第5刀：陪诊/照护单到场推进（→ARRIVED）前必须先勾健康初态互认（与主合同页同口径，后端双闸）
  const eldercare = isEldercareCompanionOrder({ title: demand.title })
  const elderHealthBlocked = eldercare && currentConfig.next === "ARRIVED" && !elderHealth.confirmed
  const advanceBlocked = isMissingCertificates || elderHealthBlocked

  // D8 地图栈归一（Batch 4 C15）：Leaflet MapComponent 出清 → MapLibre MapView 单点锚定
  // 模块2： demands.latitude/longitude 为直存列（20261213 迁移补齐）；缺失时回落成都市中心防止 NaN 点位
  const targetPoint: GeoPoint =
    typeof demand.latitude === "number" && typeof demand.longitude === "number" && Number.isFinite(demand.latitude) && Number.isFinite(demand.longitude)
      ? { lat: demand.latitude, lng: demand.longitude }
      : { lat: 30.5728, lng: 104.0668 }
  const targetDots: MapDot[] = [
    { id: `target-${demand.id}`, position: targetPoint, hot: 1, category: "服务目标" },
  ]

  const handleStatusAdvance = async () => {
    if (!currentConfig.next || loading || advanceBlocked) return
    setLoading(true)
    setErrorMsg(null)

    try {
      // 第5刀参数对齐主链：ARRIVED 附定位 + 初态互认；STARTED 附 4 位到场确认码
      const extra: { latitude?: number; longitude?: number; arrivalCode?: string; eldercareHealthConfirmed?: boolean; eldercareArrivalPhotoUrl?: string } = {}
      if (currentConfig.next === "ARRIVED") {
        const p = await getCurrentPositionSafe()
        if (p) { extra.latitude = p.lat; extra.longitude = p.lng }
        if (eldercare) {
          extra.eldercareHealthConfirmed = elderHealth.confirmed
          if (elderHealth.photoUrl) extra.eldercareArrivalPhotoUrl = elderHealth.photoUrl
        }
      }
      if (currentConfig.next === "STARTED" && arrivalCode.trim()) extra.arrivalCode = arrivalCode.trim()
      const result = await executeStatusTransition({
        nextStatus: currentConfig.next,
        imageUrls: uploadedImages,
        ...extra,
      }) as { success: boolean; updatedStatus: string }

      if (result.success) {
        toast("状态流转成功！", "success")
        setDemand((prev) => ({ ...prev, status: result.updatedStatus as DemandDetail["status"] }))
      }
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : "网络异常，更新未成功")
    } finally {
      setLoading(false)
      setIsPressing(false)
    }
  }

  const handlePhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!e.target.files || e.target.files.length === 0) return
    setUploading(true)
    setErrorMsg(null)

    try {
      const file = e.target.files[0]
      const publicUrl = await uploadPhotoWithRetry(file, demand.id)
      setUploadedImages((prev) => [...prev, publicUrl])
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : "图片上传失败，已自动重试 3 次，请检查网速")
    } finally {
      setUploading(false)
    }
  }

  const startPress = () => {
    if (!currentConfig.next || loading || advanceBlocked) return
    setIsPressing(true)
    timerRef.current = setTimeout(() => {
      handleStatusAdvance()
    }, duration)
  }

  const endPress = () => {
    setIsPressing(false)
    if (timerRef.current) {
      clearTimeout(timerRef.current)
      timerRef.current = null
    }
  }

  useEffect(() => {
    const supabase = getBrowserSupabase()
    if (!supabase) return
    const channel = supabase
      .channel(`demand:${demand.id}`)
      .on(
        "postgres_changes",
        {
          event: "UPDATE",
          schema: "public",
          table: "demands",
          filter: `id=eq.${demand.id}`,
        },
        (payload) => {
          const newStatus = (payload.new as Partial<DemandDetail>).status
          if (newStatus && newStatus !== demandStatusRef.current) {
            toast(`订单状态已更新: ${newStatus}`)
          }
          setDemand((prev) => ({ ...prev, ...(payload.new as Partial<DemandDetail>) }) as DemandDetail)
        },
      )
      .subscribe()

    return () => {
      supabase.removeChannel(channel)
      if (timerRef.current) clearTimeout(timerRef.current)
    }
  }, [demand.id])

  return (
    <div className="min-h-screen bg-zinc-50 pb-24 text-zinc-900 select-none">
      {/* Batch⑤-5：深黑顶栏→Duo 白底（服务语义零动） */}
      <header className="bg-white/90 backdrop-blur-xl border-b-2 border-[var(--color-duo-swan)] text-[var(--color-duo-eel)] p-4 sticky top-0 z-50 flex items-center justify-between shadow-sm">
        <span className="text-sm font-medium">工单 ID: {demand.id.slice(0, 8)}...</span>
        <span className="bg-[var(--color-duo-blue)] border-b-2 border-[var(--color-duo-blue-dark)] text-neutral-900 text-xs px-2 py-0.5 rounded-full font-bold">
          {currentConfig.label}
        </span>
      </header>

      <div className="max-w-md mx-auto p-4 space-y-4">
        <div className="bg-white border border-zinc-200 rounded-2xl p-5 shadow-sm text-center">
          <p className="text-xs text-zinc-400 mb-1">应收服务费</p>
          <p className="text-3xl font-black text-[var(--color-duo-green-ink)] mb-3">￥{demand.price}</p>
          <h2 className="text-base font-bold">{demand.title}</h2>
        </div>

        {/* ADR-0022 强制守护双可见（服务者侧；无便捷开关） */}
        <GuardStrip demandId={demand.id} />

        <div className="bg-white border border-zinc-200 rounded-2xl p-5 shadow-sm space-y-3">
          <h3 className="text-xs font-bold uppercase tracking-wider text-zinc-400">联系人与地址信息</h3>
          <div className="text-sm space-y-2">
            <p><span className="text-zinc-400">客户姓名：</span>{demand.client_name || "待补充（已脱敏）"}</p>
            <p><span className="text-zinc-400">服务地址：</span>{demand.address || "待补充"}</p>
          </div>
          <MapWithNoSSR
            className="h-64 w-full rounded-2xl overflow-hidden"
            focus={targetPoint}
            dots={targetDots}
          />
          <div className="grid grid-cols-3 gap-3 pt-2">
            {demand.client_phone ? (
              <a
                href={`tel:${demand.client_phone}`}
                className="touch-target flex items-center justify-center gap-2 border border-zinc-200 py-3 rounded-xl text-xs font-medium bg-zinc-50 hover:bg-zinc-100 active:scale-95 transition-transform"
              >
                拨打电话
              </a>
            ) : (
              <span
                aria-disabled="true"
                className="touch-target flex items-center justify-center gap-2 border border-zinc-200 py-3 rounded-xl text-xs font-medium bg-zinc-50 text-zinc-400 cursor-not-allowed"
              >
                拨打电话（暂无号码）
              </span>
            )}
            <a
              href={`https://uri.amap.com/navigation?to=${targetPoint.lng},${targetPoint.lat}`}
              target="_blank"
              rel="noreferrer"
              className="touch-target flex items-center justify-center gap-2 border border-zinc-200 py-3 rounded-xl text-xs font-medium bg-zinc-50 hover:bg-zinc-100 active:scale-95 transition-transform"
            >
              开启导航
            </a>
            <span
              title="在线聊天即将上线，当前请电话联系"
              aria-disabled="true"
              className="touch-target flex items-center justify-center gap-2 border border-zinc-200 py-3 rounded-xl text-xs font-medium bg-zinc-50 text-zinc-400 cursor-not-allowed"
            >
              发起聊天（即将上线）
            </span>
          </div>
        </div>

        <div className="bg-white border border-zinc-200 rounded-2xl p-5 shadow-sm">
          <h3 className="text-xs font-bold uppercase tracking-wider text-zinc-400 mb-4">服务进度条</h3>
          <div className="flex justify-between items-center text-xs relative">
            {Object.keys(STATUS_MAP).map((statusKey, index) => {
              const currentStatusIndex = Object.keys(STATUS_MAP).indexOf(demand.status)
              const isPastOrCurrent = index <= currentStatusIndex
              return (
                <div key={statusKey} className="flex flex-col items-center z-10 flex-1">
                  <div className={`w-6 h-6 rounded-full flex items-center justify-center text-xs font-bold transition-all ${isPastOrCurrent ? "bg-[var(--color-duo-green)] text-neutral-900" : "bg-[var(--color-duo-swan)] text-[var(--color-duo-wolf)]"}`}>
                    {index + 1}
                  </div>
                  <span className="mt-1 text-xs scale-90">{STATUS_MAP[statusKey as keyof typeof STATUS_MAP].label}</span>
                </div>
              )
            })}
          </div>
        </div>

        {(demand.status === "STARTED" || demand.status === "COMPLETED") && (
          <div className="bg-white border border-zinc-200 rounded-2xl p-5 shadow-sm space-y-3">
            <div className="flex justify-between items-center">
              <h3 className="text-xs font-bold uppercase tracking-wider text-zinc-400">
                完工施工凭证 <span className="text-red-500">(必填, 至少2张)</span>
              </h3>
              <span className="text-xs text-zinc-500">{uploadedImages.length}/5</span>
            </div>

            <div className="grid grid-cols-3 gap-2">
              {uploadedImages.map((url, i) => (
                <div key={i} className="aspect-square relative rounded-xl overflow-hidden border border-zinc-100">
                  <Image src={url} alt="完工凭证" width={400} height={400} className="w-full h-full object-cover" />
                </div>
              ))}

              {demand.status === "STARTED" && uploadedImages.length < 5 && (
                <button
                  onClick={() => fileInputRef.current?.click()}
                  disabled={uploading}
                  className="touch-target aspect-square flex flex-col items-center justify-center border-2 border-dashed border-zinc-200 rounded-xl hover:bg-zinc-50 active:scale-95 transition-transform disabled:opacity-50"
                >
                  {uploading ? (
                    <div className="w-5 h-5 border-2 border-zinc-400 border-t-transparent rounded-full animate-spin" />
                  ) : (
                    <>
                      <span className="text-xl font-black">+</span>
                      <span className="text-xs text-zinc-400 mt-1">现场拍照</span>
                    </>
                  )}
                </button>
              )}
            </div>

            <input
              type="file"
              accept="image/*"
              capture="environment"
              ref={fileInputRef}
              onChange={handlePhotoUpload}
              className="hidden"
            />
          </div>
        )}

        {demand.status === "DEPARTED" && (
          <EldercareArrivalHealthCheck demandId={demand.id} title={demand.title} onChange={setElderHealth} />
        )}

        {demand.status === "ARRIVED" && (
          <div className="bg-white border border-zinc-200 rounded-2xl p-5 shadow-sm space-y-2">
            <h3 className="text-xs font-bold uppercase tracking-wider text-zinc-400">开工确认完成</h3>
            <input
              aria-label="到场确认码"
              data-testid="arrival-code-input"
              value={arrivalCode}
              onChange={(e) => setArrivalCode(e.target.value.replace(/[^\d]/g, "").slice(0, 4))}
              placeholder="4 位到场确认码（问买家要）"
              inputMode="numeric"
              className="min-h-[44px] w-full rounded-2xl border border-zinc-200 px-3 text-base outline-none focus:border-[var(--color-duo-blue)]"
            />
            <p className="text-xs text-zinc-500">或等买家确认到达 / 在订单附近定位后直接开工。</p>
          </div>
        )}

        {errorMsg && (
          <div className="p-3 bg-red-50 text-red-500 text-xs rounded-xl border border-red-200">
            {errorMsg}
          </div>
        )}
      </div>

      {currentConfig.next && (
        <div className="fixed bottom-0 left-0 right-0 p-4 pb-[max(env(safe-area-inset-bottom,0px),1rem)] bg-white/80 backdrop-blur border-t border-zinc-200 flex justify-center z-50">
          <div
                        className={`duo-3d-button relative w-full max-w-md h-14 rounded-2xl overflow-hidden select-none touch-manipulation bg-[var(--color-duo-green)] border-[var(--color-duo-green-dark)] text-neutral-900 transition-all ${advanceBlocked ? "cursor-not-allowed opacity-60 saturate-50" : "cursor-pointer active:brightness-95"}`}
            onMouseDown={startPress}
            onMouseUp={endPress}
            onMouseLeave={endPress}
            onTouchStart={startPress}
            onTouchEnd={endPress}
          >
            {!advanceBlocked && (
              <div
                                className="absolute left-0 top-0 bottom-0 bg-white/30 origin-left"
                style={{
                  width: isPressing ? "100%" : "0%",
                  transition: isPressing ? "width 1500ms linear" : "width 200ms ease-out",
                }}
              />
            )}

            <div className="absolute inset-0 flex items-center justify-center font-extrabold text-base text-neutral-900 pointer-events-none">
              {loading ? (
                <div className="w-5 h-5 border-2 border-current border-t-transparent rounded-full animate-spin" />
              ) : elderHealthBlocked ? (
                "请先勾选上方长辈健康初态互认"
              ) : isMissingCertificates ? (
                `请先拍 ${2 - uploadedImages.length} 张完工照 (还差 ${2 - uploadedImages.length} 张)`
              ) : (
                currentConfig.btnText
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
