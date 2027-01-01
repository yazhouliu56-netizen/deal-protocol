"use client";

/**
 * 批13 拆分：已结算区两小面板（平台暂存电子凭证 + 收藏/复约动作行），自 ContractWorkspace 原位抽出。
 * 收藏切换状态收归本组件；文案、data-testid、请求口径逐字不变。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { fireDuoConfetti } from "@/lib/duo-confetti";
import { formatYuan } from "@/lib/format";
import ConfirmDialog from "@/components/workspace/ConfirmDialog";
import { LightboxShell } from "@/components/shared/ModalShell";
import { downscalePhotoToDataUrl } from "@/lib/photo";
import {
  WARRANTY_STATUS_LABEL,
  hoursUntilDeadline,
  remainingWarrantyDays,
  type WarrantyClaimStatus,
} from "@/lib/warranty/core";
import { Ban, Camera, RefreshCw, ShieldCheck, Star } from "lucide-react";
import ComplaintReportButton from "@/components/safety/ComplaintReportButton";
import SafetyBriefingCard, { type SafetyBriefingData } from "./SafetyBriefingCard";

export interface EscrowReceiptLike {
  channel: string | null;
  amount: number | null;
  provider_payment_id: string | null;
  created_at: string;
}

/** 《平台保障电子凭证》卡（HELD 且有台账时渲染，显隐由父页控制）。 */
export function ContractEscrowReceipt({ receipt }: { receipt: EscrowReceiptLike }) {
  // 批14 克制庆祝：全款平台暂存刚生效（凭证 2 分钟内新鲜）且同会话未庆祝过 → 轻盈彩带一次
  useEffect(() => {
    try {
      const freshMs = Date.now() - Date.parse(receipt.created_at);
      const key = `duo-confetti-escrow-${receipt.provider_payment_id ?? receipt.created_at}`;
      if (Number.isFinite(freshMs) && freshMs >= 0 && freshMs < 120_000 && !sessionStorage.getItem(key)) {
        fireDuoConfetti();
        sessionStorage.setItem(key, "1");
      }
    } catch {
      /* 庆祝失败不打扰主流程 */
    }
  }, [receipt.created_at, receipt.provider_payment_id]);
  return (
    <section className="rounded-3xl border border-[var(--color-duo-green)]/40 bg-[var(--color-duo-green)]/5 p-5 shadow-sm" data-testid="escrow-receipt">
      <h2 className="font-bold text-[var(--color-duo-eel)]">《平台保障电子凭证》</h2>
      <div className="mt-2 grid gap-1.5 text-sm leading-6 sm:grid-cols-2">
        <p><span className="font-medium text-[var(--color-duo-wolf)]">平台暂存流水号：</span>{receipt.provider_payment_id ?? "—"}</p>
        <p><span className="font-medium text-[var(--color-duo-wolf)]">实付金额：</span><b className="text-[var(--color-duo-eel)]">{formatYuan(Number(receipt.amount ?? 0))}</b>（与合同全款一致）</p>
        <p><span className="font-medium text-[var(--color-duo-wolf)]">支付渠道：</span>{receipt.channel === "mock" ? (process.env.NODE_ENV === "production" ? "平台保障暂存" : "本地测试通道（模拟付款到平台暂存）") : (receipt.channel ?? "—")}</p>
        <p><span className="font-medium text-[var(--color-duo-wolf)]">平台暂存时间：</span>{receipt.created_at ? new Date(receipt.created_at).toLocaleString("zh-CN", { hour12: false }) : "—"}</p>
      </div>
      <p className="mt-1.5 text-[11px] text-[var(--color-duo-hare)]">本凭证由平台支付台账生成，流水号可在「我的钱包 · 消费与退款账单」中核对。</p>
    </section>
  );
}

/** 结算后留存动作行：收藏信赖对方 + 一键复约老熟人（买家复约带上次协议预填）。 */
export function ContractSettledActions(props: {
  contractId: string;
  customerId: string | null | undefined;
  providerId: string | null | undefined;
  isCustomer: boolean;
  /** 批15 拉黑对方（父页二次确认后执行） */
  onBlockOther?: () => void;
  blockedOther?: boolean;
}) {
  const { contractId, customerId, providerId, isCustomer, onBlockOther, blockedOther } = props;
  const [favBusy, setFavBusy] = useState(false);
  const [favDone, setFavDone] = useState(false);

  const toggleContractFav = async () => {
    const otherId = isCustomer ? providerId : customerId;
    if (!otherId || favBusy) return;
    setFavBusy(true);
    try {
      if (favDone) {
        const r = await fetch(`/api/favorites?providerId=${encodeURIComponent(otherId)}`, { method: "DELETE" });
        if (r.ok) setFavDone(false);
      } else {
        const r = await fetch("/api/favorites", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ providerId: otherId, lastContractId: contractId }),
        });
        if (r.ok) setFavDone(true);
      }
    } catch {
      /* 收藏失败保持原状 */
    } finally {
      setFavBusy(false);
    }
  };

  return (
    <div className="flex flex-wrap gap-2" data-testid="settled-retention-actions">
      <button
        type="button"
        data-testid="contract-favorite-btn"
        disabled={favBusy}
        onClick={() => void toggleContractFav()}
        className={`inline-flex min-h-[44px] items-center rounded-full px-4 text-sm font-bold shadow-sm disabled:opacity-50 ${favDone ? "bg-amber-400 text-neutral-900" : "bg-white text-[var(--color-duo-blue-ink)]"}`}
      >
        {favDone ? (<span className="inline-flex items-center gap-1"><Star className="size-4" aria-hidden="true" />已收藏 TA</span>) : (<span className="inline-flex items-center gap-1"><Star className="size-4" aria-hidden="true" />收藏 TA</span>)}
      </button>
      {isCustomer && providerId && (
        <button
          type="button"
          data-testid="contract-rebook-btn"
          onClick={() => { window.location.href = `/?rebook=${contractId}`; }}
          className="inline-flex min-h-[44px] items-center rounded-full bg-[var(--color-duo-green)] px-4 text-sm font-bold text-neutral-900 shadow-sm"
        >
          <RefreshCw className="mr-1 inline size-4" aria-hidden="true" />再次约 TA（沿用上次协议）
        </button>
      )}
      {onBlockOther && (
        blockedOther ? (
          <span className="inline-flex min-h-[44px] items-center gap-1 rounded-full bg-zinc-100 px-4 text-sm font-bold text-zinc-500" data-testid="contract-blocked-state">
            <Ban className="size-4" aria-hidden="true" />已拉黑 · 不再匹配
          </span>
        ) : (
          <button
            type="button"
            data-testid="contract-block-btn"
            onClick={onBlockOther}
            className="inline-flex min-h-[44px] items-center gap-1 rounded-full border border-red-300 bg-white px-4 text-sm font-bold text-red-700 shadow-sm active:scale-[0.98]"
          >
            <Ban className="size-4" aria-hidden="true" />拉黑 TA / 不再匹配
          </button>
        )
      )}
      {/* 第3A刀：拉黑旁投诉入口（对方 ID 由父组件 customer/provider 按 isCustomer 推导） */}
      <ComplaintReportButton targetUserId={(isCustomer ? providerId : customerId) ?? null} contractId={contractId} testId="settled-complaint-btn" />
    </div>
  );
}

interface WarrantyClaimView {
  id: string;
  reason: string;
  photo_urls: string[];
  status: WarrantyClaimStatus;
  provider_reply: string | null;
  provider_evidence_photos: string[];
  completion_photos: string[];
  completion_note: string | null;
  ai_review: { recommendation?: string; score?: number; rationale?: string[] } | null;
  response_deadline: string;
  created_at: string;
}

const WARRANTY_ADVICE_LABEL: Record<string, string> = {
  uphold_scope: "AI 初审倾向：超出原合同范围",
  in_warranty: "AI 初审倾向：属质保范围",
  manual: "AI 初审建议：人工复核裁定",
};

/**
 * 批17B 质保面板：徽章（只读结算快照）+ 买家发起（带图）+ 服务方三选一响应 + 交验/确认。
 * 所有不可逆动作走 ConfirmDialog 二次确认；照片统一灯箱查看。
 */
export function ContractWarrantyPanel(props: {
  contractId: string;
  isCustomer: boolean;
  isProvider: boolean;
  warrantyDays: number;
  expiresAtIso: string | null;
}) {
  const { contractId, isCustomer, isProvider, warrantyDays, expiresAtIso } = props;
  const [claims, setClaims] = useState<WarrantyClaimView[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [err, setErr] = useState("");
  const [applyReason, setApplyReason] = useState("");
  const [applyPhotos, setApplyPhotos] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<{
    title: string;
    body: string;
    confirmLabel: string;
    danger?: boolean;
    onConfirm: () => Promise<void> | void;
  } | null>(null);
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  const [disputeTexts, setDisputeTexts] = useState<Record<string, string>>({});
  const [disputePhotos, setDisputePhotos] = useState<Record<string, string[]>>({});
  const [proofPhotos, setProofPhotos] = useState<Record<string, string[]>>({});
  const [proofNotes, setProofNotes] = useState<Record<string, string>>({});
  const runsRef = useRef(0);

  const load = useCallback(async () => {
    try {
      const r = await fetch(`/api/contracts/${contractId}/warranty`);
      const j = (await r.json().catch(() => null)) as { claims?: WarrantyClaimView[] } | null;
      if (r.ok && j?.claims) setClaims(j.claims);
    } catch {
      /* 列表加载失败保持空态，不阻断已结算区 */
    } finally {
      setLoaded(true);
    }
  }, [contractId]);

  useEffect(() => {
    queueMicrotask(() => {
      void load();
    });
  }, [load]);

  const remaining = remainingWarrantyDays(expiresAtIso);
  const inWarranty = expiresAtIso != null && remaining > 0;
  const inFlight = claims.some((c) => ["pending_response", "accepted", "proof_submitted", "disputed_scope"].includes(c.status));

  async function pickPhoto(file: File | undefined, append: (url: string) => void) {
    if (!file) return;
    const url = await downscalePhotoToDataUrl(file, { maxSide: 1024, quality: 0.82 }).catch(() => null);
    if (url) append(url);
  }

  async function runAction(fn: () => Promise<Response>, okMsg?: () => void) {
    setBusy(true);
    setErr("");
    try {
      const r = await fn();
      const j = (await r.json().catch(() => null)) as { error?: string } | null;
      if (!r.ok) {
        setErr(j?.error ?? "操作失败，请稍后再试");
        return;
      }
      okMsg?.();
      await load();
    } catch {
      setErr("网络异常，请稍后再试");
    } finally {
      setBusy(false);
      setConfirm(null);
    }
  }

  const ask = (cfg: NonNullable<typeof confirm>) => setConfirm(cfg);

  if (warrantyDays <= 0) return null;

  return (
    <section className="rounded-3xl border border-[var(--color-duo-green)]/40 bg-emerald-50/60 p-4 shadow-sm" data-testid="warranty-panel">
      <div className="flex flex-wrap items-center gap-2">
        <ShieldCheck className="size-5 text-[var(--color-duo-green-ink)]" aria-hidden="true" />
        {inWarranty ? (
          <span className="rounded-full bg-[var(--color-duo-green)] px-3 py-1 text-sm font-bold text-neutral-900" data-testid="warranty-badge">
            质保保护中（剩余 {remaining} 天）
          </span>
        ) : (
          <span className="rounded-full bg-zinc-200 px-3 py-1 text-sm font-bold text-zinc-600" data-testid="warranty-expired-badge">
            质保期已过
          </span>
        )}
        <span className="text-xs text-[var(--color-duo-wolf)]">结算起 {warrantyDays} 天 · 免费返修每合同最多 2 次</span>
      </div>

      {err && (
        <p className="mt-2 rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700" role="alert" data-testid="warranty-error">
          {err}
        </p>
      )}

      {isCustomer && inWarranty && !inFlight && claims.length < 2 && (
        <div className="mt-3 rounded-2xl bg-white p-3">
          <label className="block text-sm font-bold text-[var(--color-duo-eel)]" htmlFor={`warranty-reason-${contractId}`}>
            质保期内发现问题？发起免费返修
          </label>
          <textarea
            id={`warranty-reason-${contractId}`}
            data-testid="warranty-reason-input"
            value={applyReason}
            onChange={(e) => setApplyReason(e.target.value)}
            placeholder="具体描述问题（部位、现象、与原交付的关系）"
            className="mt-2 w-full rounded-xl border border-[var(--color-duo-swan)] px-3 py-2 text-base focus:border-[var(--color-duo-blue)] focus:outline-none"
            rows={3}
          />
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <label className="inline-flex min-h-[44px] cursor-pointer items-center gap-1.5 rounded-full border border-[var(--color-duo-swan)] bg-white px-3.5 text-sm font-bold text-[var(--color-duo-blue-ink)]">
              <Camera className="size-4" aria-hidden="true" />
              上传问题照片
              <input
                type="file"
                accept="image/*"
                data-testid="warranty-photo-input"
                className="sr-only"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = "";
                  void pickPhoto(f, (url) => setApplyPhotos((prev) => [...prev, url].slice(0, 3)));
                }}
              />
            </label>
            <span className="text-xs text-[var(--color-duo-hare)]">已附 {applyPhotos.length} 张（至少 1 张）</span>
            <button
              type="button"
              data-testid="warranty-apply-btn"
              disabled={busy || applyReason.trim().length < 4 || applyPhotos.length === 0}
              onClick={() =>
                ask({
                  title: "发起质保返修？",
                  body: "将向原服务方发出免费返修单，对方须在 48 小时内响应。本单不收费、不占发单额度。",
                  confirmLabel: "确认发起",
                  onConfirm: () =>
                    runAction(
                      () =>
                        fetch(`/api/contracts/${contractId}/warranty`, {
                          method: "POST",
                          headers: { "content-type": "application/json" },
                          body: JSON.stringify({ reason: applyReason, photoUrls: applyPhotos }),
                        }),
                      () => {
                        setApplyReason("");
                        setApplyPhotos([]);
                      },
                    ),
                })
              }
              className="inline-flex min-h-[44px] items-center rounded-full bg-[var(--color-duo-green)] px-4 text-sm font-bold text-neutral-900 shadow-sm disabled:opacity-50 active:scale-[0.98]"
            >
              发起免费返修
            </button>
          </div>
        </div>
      )}

      {loaded && claims.length > 0 && (
        <div className="mt-3 space-y-3">
          {claims.map((c) => {
            const hoursLeft = hoursUntilDeadline(c.response_deadline);
            return (
              <article key={c.id} className="rounded-2xl bg-white p-3" data-testid={`warranty-claim-${c.id}`}>
                <p className="flex flex-wrap items-center gap-2 text-sm font-bold text-[var(--color-duo-eel)]">
                  <span>{WARRANTY_STATUS_LABEL[c.status]}</span>
                  <span className="text-xs font-normal text-[var(--color-duo-hare)]">{new Date(c.created_at).toLocaleString("zh-CN", { hour12: false })}</span>
                </p>
                <p className="mt-1 text-sm leading-6 text-[var(--color-duo-wolf)]">问题：{c.reason}</p>
                {c.photo_urls.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-2">
                    {c.photo_urls.map((u, i) => (
                      <button key={i} type="button" onClick={() => setLightboxUrl(u)} aria-label={`查看问题照片 ${i + 1}`}>
                        {/* eslint-disable-next-line @next/next/no-img-element -- 返修证据缩略图 */}
                        <img src={u} alt={`问题照片 ${i + 1}`} className="h-16 w-16 rounded-xl object-cover" />
                      </button>
                    ))}
                  </div>
                )}
                {c.status === "pending_response" && (
                  <p className="mt-1 text-xs font-bold text-amber-700" data-testid={`warranty-deadline-${c.id}`}>
                    响应截止：{new Date(c.response_deadline).toLocaleString("zh-CN", { hour12: false })}（剩约 {hoursLeft} 小时）
                  </p>
                )}
                {c.provider_reply && <p className="mt-1 text-sm leading-6 text-[var(--color-duo-wolf)]">服务方回复：{c.provider_reply}</p>}
                {c.provider_evidence_photos.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-2">
                    {c.provider_evidence_photos.map((u, i) => (
                      <button key={i} type="button" onClick={() => setLightboxUrl(u)} aria-label={`查看申辩证据 ${i + 1}`}>
                        {/* eslint-disable-next-line @next/next/no-img-element -- 申辩证据缩略图 */}
                        <img src={u} alt={`申辩证据 ${i + 1}`} className="h-16 w-16 rounded-xl object-cover" />
                      </button>
                    ))}
                  </div>
                )}
                {c.status === "disputed_scope" && c.ai_review && (
                  <p className="mt-1 rounded-xl bg-[var(--color-duo-blue-mist)] px-3 py-2 text-xs leading-5 text-[var(--color-duo-blue-ink)]" data-testid={`warranty-ai-review-${c.id}`}>
                    {WARRANTY_ADVICE_LABEL[String(c.ai_review.recommendation ?? "manual")] ?? "AI 初审建议：人工复核裁定"}
                    {Array.isArray(c.ai_review.rationale) && c.ai_review.rationale.length > 0 ? `：${c.ai_review.rationale.join("；")}` : ""}
                  </p>
                )}
                {c.completion_photos.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-2">
                    {c.completion_photos.map((u, i) => (
                      <button key={i} type="button" onClick={() => setLightboxUrl(u)} aria-label={`查看返工完工图 ${i + 1}`}>
                        {/* eslint-disable-next-line @next/next/no-img-element -- 返工完工缩略图 */}
                        <img src={u} alt={`返工完工图 ${i + 1}`} className="h-16 w-16 rounded-xl object-cover" />
                      </button>
                    ))}
                  </div>
                )}
                {c.completion_note && <p className="mt-1 text-sm leading-6 text-[var(--color-duo-wolf)]">返工说明：{c.completion_note}</p>}

                {isProvider && c.status === "pending_response" && (
                  <div className="mt-3 space-y-2">
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        data-testid={`warranty-accept-btn-${c.id}`}
                        disabled={busy}
                        onClick={() =>
                          ask({
                            title: "接受质保返修？",
                            body: "接受后请完成返工并上传完工图交验，买家确认后本单结案。",
                            confirmLabel: "接受返修",
                            onConfirm: () =>
                              runAction(() =>
                                fetch(`/api/warranty/${c.id}/respond`, {
                                  method: "POST",
                                  headers: { "content-type": "application/json" },
                                  body: JSON.stringify({ action: "accept" }),
                                }),
                              ),
                          })
                        }
                        className="inline-flex min-h-[44px] items-center rounded-full bg-[var(--color-duo-green)] px-4 text-sm font-bold text-neutral-900 shadow-sm disabled:opacity-50 active:scale-[0.98]"
                      >
                        接受返修
                      </button>
                      <button
                        type="button"
                        data-testid={`warranty-reject-btn-${c.id}`}
                        disabled={busy}
                        onClick={() =>
                          ask({
                            title: "拒绝返修？",
                            body: "无正当依据拒绝质保返修将记录违约并扣减信用分（-5）。若确属超范围请走下方申辩通道（免盲扣、传图复核）。",
                            confirmLabel: "确认拒绝",
                            danger: true,
                            onConfirm: () =>
                              runAction(() =>
                                fetch(`/api/warranty/${c.id}/respond`, {
                                  method: "POST",
                                  headers: { "content-type": "application/json" },
                                  body: JSON.stringify({ action: "reject_unjustified" }),
                                }),
                              ),
                          })
                        }
                        className="inline-flex min-h-[44px] items-center rounded-full border border-red-300 bg-white px-4 text-sm font-bold text-red-700 disabled:opacity-50 active:scale-[0.98]"
                      >
                        无据拒绝
                      </button>
                    </div>
                    <div className="rounded-xl bg-[var(--color-duo-polar)] p-3">
                      <label className="block text-sm font-bold text-[var(--color-duo-eel)]" htmlFor={`warranty-dispute-reason-${c.id}`}>
                        超出原合同范围？传图申辩（免盲扣走复核）
                      </label>
                      <textarea
                        id={`warranty-dispute-reason-${c.id}`}
                        data-testid={`warranty-dispute-reason-${c.id}`}
                        value={disputeTexts[c.id] ?? ""}
                        onChange={(e) => setDisputeTexts((p) => ({ ...p, [c.id]: e.target.value }))}
                        placeholder="说明为何不属于原合同范围（部位/新损坏/人为等）"
                        className="mt-2 w-full rounded-xl border border-[var(--color-duo-swan)] px-3 py-2 text-base focus:border-[var(--color-duo-blue)] focus:outline-none"
                        rows={2}
                      />
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        <label className="inline-flex min-h-[44px] cursor-pointer items-center gap-1.5 rounded-full border border-[var(--color-duo-swan)] bg-white px-3.5 text-sm font-bold text-[var(--color-duo-blue-ink)]">
                          <Camera className="size-4" aria-hidden="true" />
                          申辩证据图
                          <input
                            type="file"
                            accept="image/*"
                            data-testid={`warranty-dispute-photo-${c.id}`}
                            className="sr-only"
                            onChange={(e) => {
                              const f = e.target.files?.[0];
                              e.target.value = "";
                              void pickPhoto(f, (url) => setDisputePhotos((p) => ({ ...p, [c.id]: [...(p[c.id] ?? []), url].slice(0, 3) })));
                            }}
                          />
                        </label>
                        <span className="text-xs text-[var(--color-duo-hare)]">已附 {(disputePhotos[c.id] ?? []).length} 张（至少 1 张）</span>
                        <button
                          type="button"
                          data-testid={`warranty-dispute-btn-${c.id}`}
                          disabled={busy || (disputeTexts[c.id] ?? "").trim().length < 6 || (disputePhotos[c.id] ?? []).length === 0}
                          onClick={() =>
                            ask({
                              title: "提交超范围申辩？",
                              body: "申辩期间不扣分，平台将结合双方证据复核裁定；确属超范围则免扣关闭。",
                              confirmLabel: "提交申辩",
                              onConfirm: () =>
                                runAction(() =>
                                  fetch(`/api/warranty/${c.id}/respond`, {
                                    method: "POST",
                                    headers: { "content-type": "application/json" },
                                    body: JSON.stringify({
                                      action: "dispute_scope",
                                      reason: disputeTexts[c.id] ?? "",
                                      evidencePhotos: disputePhotos[c.id] ?? [],
                                    }),
                                  }),
                                ),
                            })
                          }
                          className="inline-flex min-h-[44px] items-center rounded-full bg-[var(--color-duo-blue)] px-4 text-sm font-bold text-white shadow-sm disabled:opacity-50 active:scale-[0.98]"
                        >
                          提交申辩
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                {isProvider && c.status === "accepted" && (
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <label className="inline-flex min-h-[44px] cursor-pointer items-center gap-1.5 rounded-full border border-[var(--color-duo-swan)] bg-white px-3.5 text-sm font-bold text-[var(--color-duo-blue-ink)]">
                      <Camera className="size-4" aria-hidden="true" />
                      返工完工图
                      <input
                        type="file"
                        accept="image/*"
                        data-testid={`warranty-proof-photo-${c.id}`}
                        className="sr-only"
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          e.target.value = "";
                          void pickPhoto(f, (url) => setProofPhotos((p) => ({ ...p, [c.id]: [...(p[c.id] ?? []), url].slice(0, 3) })));
                        }}
                      />
                    </label>
                    <input
                      aria-label="返工说明"
                      data-testid={`warranty-proof-note-${c.id}`}
                      value={proofNotes[c.id] ?? ""}
                      onChange={(e) => setProofNotes((p) => ({ ...p, [c.id]: e.target.value }))}
                      placeholder="返工说明（可选）"
                      className="min-h-[44px] flex-1 rounded-full border border-[var(--color-duo-swan)] px-3.5 text-base focus:border-[var(--color-duo-blue)] focus:outline-none"
                    />
                    <button
                      type="button"
                      data-testid={`warranty-submit-proof-btn-${c.id}`}
                      disabled={busy || (proofPhotos[c.id] ?? []).length === 0}
                      onClick={() =>
                        ask({
                          title: "提交返工交验？",
                          body: "完工图将展示给买家确认，确认合格后本单结案并计入质保服务。",
                          confirmLabel: "提交交验",
                          onConfirm: () =>
                            runAction(() =>
                              fetch(`/api/warranty/${c.id}/submit-proof`, {
                                method: "POST",
                                headers: { "content-type": "application/json" },
                                body: JSON.stringify({ photos: proofPhotos[c.id] ?? [], note: proofNotes[c.id] ?? "" }),
                              }),
                            ),
                        })
                      }
                      className="inline-flex min-h-[44px] items-center rounded-full bg-[var(--color-duo-green)] px-4 text-sm font-bold text-neutral-900 shadow-sm disabled:opacity-50 active:scale-[0.98]"
                    >
                      提交返工交验
                    </button>
                    <span className="text-xs text-[var(--color-duo-hare)]">已附 {(proofPhotos[c.id] ?? []).length} 张</span>
                  </div>
                )}

                {isCustomer && c.status === "proof_submitted" && (
                  <button
                    type="button"
                    data-testid={`warranty-confirm-btn-${c.id}`}
                    disabled={busy}
                    onClick={() =>
                      ask({
                        title: "确认返修合格结案？",
                        body: "确认后本次返修正式结案，并计入服务方质保服务记录。",
                        confirmLabel: "确认合格结案",
                        onConfirm: () =>
                          runAction(() =>
                            fetch(`/api/warranty/${c.id}/confirm`, {
                              method: "POST",
                              headers: { "content-type": "application/json" },
                              body: JSON.stringify({}),
                            }),
                          ),
                    })
                    }
                    className="mt-3 inline-flex min-h-[44px] items-center rounded-full bg-[var(--color-duo-green)] px-4 text-sm font-bold text-neutral-900 shadow-sm disabled:opacity-50 active:scale-[0.98]"
                  >
                    ✓ 确认返修合格，结案
                  </button>
                )}
              </article>
            );
          })}
        </div>
      )}

      <ConfirmDialog
        open={confirm != null}
        title={confirm?.title ?? ""}
        body={confirm?.body}
        confirmLabel={confirm?.confirmLabel ?? "确认"}
        danger={confirm?.danger}
        busy={busy}
        onConfirm={() => {
          runsRef.current++;
          void confirm?.onConfirm();
        }}
        onCancel={() => setConfirm(null)}
      />
      <LightboxShell open={!!lightboxUrl} onClose={() => setLightboxUrl(null)} label="返修照片大图" testId="warranty-lightbox">
        {lightboxUrl && (
          // eslint-disable-next-line @next/next/no-img-element -- 返修证据大图 dataURL
          <img src={lightboxUrl} alt="返修照片" className="max-h-[88dvh] max-w-full rounded-2xl object-contain shadow-2xl" />
        )}
      </LightboxShell>
    </section>
  );
}

/** 第2-1B刀：已结算区《今日安心简报》回顾卡（自取最新简报只读展示，显隐由父页控制）。 */
export function ContractBriefingPanel({ contractId }: { contractId: string }) {
  const [briefing, setBriefing] = useState<SafetyBriefingData | null>(null);
  useEffect(() => {
    let cancelled = false;
    void fetch(`/api/contracts/${contractId}/briefing`)
      .then((r) => (r.ok ? (r.json() as Promise<{ briefing?: SafetyBriefingData | null }>) : null))
      .then((j) => { if (!cancelled && j?.briefing) setBriefing(j.briefing); })
      .catch(() => { /* 简报预读失败不阻断结算区 */ });
    return () => { cancelled = true; };
  }, [contractId]);
  return <SafetyBriefingCard briefing={briefing} />;
}
