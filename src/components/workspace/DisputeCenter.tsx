"use client";

/**
 * 13A 争议协商与举证中心（合同页内嵌）：
 * 争议状态 + 证据时间轴 + 反证表单（文字+压缩图片）+ 和解提议/响应 + AI 小法官建议。
 * 无争议时不渲染（发起入口仍在合同页「取消 / 争议」区）。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useSession } from "@/components/SessionProvider";
import { downscalePhotoToDataUrl } from "@/lib/photo";
import ConfirmDialog from "./ConfirmDialog";
import { Ban, Camera, Scale, Sparkles } from "lucide-react";
import ComplaintReportButton from "@/components/safety/ComplaintReportButton";

interface ProposalView {
  ratio: number | null;
  amount: number | null;
  reason: string | null;
  by: string | null;
  status: string | null;
  expiresAt: string | null;
}
interface DisputeDetail {
  id: string;
  source: string;
  status: string;
  reason: string;
  channel: string | null;
  initiatorId: string | null;
  evidence: unknown;
  responderEvidence: unknown;
  proposal: ProposalView | null;
  aiSuggestion: { ratio: number | null; rationale: string | null } | null;
  proposalCap?: number | null;
  resolution: string | null;
  createdAt: string;
}

function evidenceText(v: unknown): string {
  if (v == null) return "";
  if (typeof v === "string") return v;
  if (typeof v === "object") {
    const o = v as { text?: unknown; photos?: unknown };
    const parts: string[] = [];
    if (typeof o.text === "string" && o.text) parts.push(o.text);
    if (Array.isArray(o.photos) && o.photos.length > 0) parts.push(`（图片证据 ${o.photos.length} 张）`);
    return parts.join(" ") || JSON.stringify(v).slice(0, 300);
  }
  return String(v);
}

export default function DisputeCenter({
  contractId,
  amountYuan,
  stageLabel,
  onChanged,
  otherUserId,
  onBlockRequest,
}: {
  contractId: string;
  amountYuan: number;
  stageLabel: string;
  onChanged?: () => void;
  /** 批15：对方用户 id（拉黑入口） */
  otherUserId?: string | null;
  onBlockRequest?: () => void;
}) {
  const { user } = useSession();
  const [dispute, setDispute] = useState<DisputeDetail | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [note, setNote] = useState("");

  // 22B 发起争议统一入口（原合同页「取消 / 争议」小卡迁入本中心，端点与确认流不变）
  const [reasonText, setReasonText] = useState("");
  const [initiateOpen, setInitiateOpen] = useState(false);
  const [initiateBusy, setInitiateBusy] = useState(false);

  const [counterText, setCounterText] = useState("");
  const [counterPhotos, setCounterPhotos] = useState<string[]>([]);
  const photoInputRef = useRef<HTMLInputElement>(null);

  const [ratioText, setRatioText] = useState("");
  const [proposalReason, setProposalReason] = useState("");
  const [judgeText, setJudgeText] = useState("");
  const [judgeBusy, setJudgeBusy] = useState(false);
  const [acceptOpen, setAcceptOpen] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/disputes/detail?contractId=${contractId}`);
      if (res.status === 404) {
        setDispute(null);
        return;
      }
      if (!res.ok) return;
      const j = (await res.json()) as DisputeDetail;
      setDispute(j.source === "contract" ? j : null);
    } catch {
      /* 查询失败不渲染中心区，不打扰主流程 */
    } finally {
      setLoaded(true);
    }
  }, [contractId]);

  useEffect(() => {
    queueMicrotask(() => {
      void load();
    });
  }, [load]);

  const submitInitiate = async () => {
    setInitiateBusy(true);
    try {
      const res = await fetch(`/api/contracts/${contractId}/disputes`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "open_dispute",
          reason: reasonText.trim() || "服务争议（工作台发起）",
        }),
      });
      const j = (await res.json().catch(() => null)) as { error?: string; message?: string } | null;
      if (res.ok) {
        setInitiateOpen(false);
        setReasonText("");
        setNote("争议已发起，款项冻结，平台将依据协议与双方证据裁决。");
        await load();
        onChanged?.();
      } else {
        setErr(j?.error ?? j?.message ?? `发起争议失败（状态码 ${res.status}）`);
      }
    } catch {
      setErr("发起争议失败，请稍后重试");
    } finally {
      setInitiateBusy(false);
    }
  };

  if (!loaded) return null;
  if (!dispute) {
    return (
      <section className="space-y-3 rounded-2xl border border-[var(--color-duo-swan)] bg-white p-5 shadow-sm" data-testid="dispute-initiate">
        <h2 className="flex items-center gap-1.5 text-base font-bold text-[var(--color-duo-eel)]"><Scale className="size-5" aria-hidden="true" />争议中心</h2>
        <p className="text-sm leading-6 text-[var(--color-duo-wolf)]">
          协商不拢时可在此发起争议：款项即时冻结，双方举证、互提和解方案，平台按证据与协议裁决。小瑕疵建议先走「退回补充 / 要求整改」，不用冻结整单。
        </p>
        {err && <p className="rounded-2xl bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">{err}</p>}
        {note && <p className="rounded-2xl bg-[var(--color-duo-blue-mist)] px-3 py-2 text-sm text-[var(--color-duo-blue-ink)]" role="status">{note}</p>}
        <div className="flex flex-wrap items-center gap-2">
          <input
            className="min-h-[44px] w-full max-w-xs rounded-2xl border border-[var(--color-duo-swan)] bg-white px-3 text-base outline-none focus:border-[var(--color-duo-blue)]"
            placeholder="争议原因（可选）"
            aria-label="争议原因"
            value={reasonText}
            onChange={(e) => setReasonText(e.target.value)}
          />
          <button
            type="button"
            disabled={initiateBusy}
            onClick={() => setInitiateOpen(true)}
            className="inline-flex min-h-[44px] items-center rounded-full border border-red-300 bg-white px-4 text-sm font-bold text-red-700 hover:bg-red-50 disabled:opacity-50"
          >
            发起争议
          </button>
        </div>
        <ConfirmDialog
          open={initiateOpen}
          title="发起争议"
          danger
          body="发起后平台将依据协议条款与双方证据进行裁决，争议处理期间相关款项将被冻结，确认发起吗？"
          confirmLabel="确认发起争议"
          busy={initiateBusy}
          onCancel={() => setInitiateOpen(false)}
          onConfirm={() => void submitInitiate()}
        />
      </section>
    );
  }

  const myId = user?.id ?? "";
  const isInitiator = dispute.initiatorId === myId;
  const pending = dispute.proposal?.status === "pending";
  const cap = dispute.proposalCap ?? 60;
  const ratioNum = Number(ratioText);
  const proposalAmount = amountYuan > 0 && Number.isFinite(ratioNum) ? (amountYuan * Math.min(ratioNum, cap)) / 100 : 0;

  const wrap = async (fn: () => Promise<{ ok: boolean; msg: string }>) => {
    setBusy(true);
    setErr("");
    setNote("");
    try {
      const r = await fn();
      if (r.ok) {
        setNote(r.msg);
        await load();
        onChanged?.();
      } else {
        setErr(r.msg);
      }
    } finally {
      setBusy(false);
    }
  };

  const onPickPhotos = async (files: FileList | null) => {
    if (!files) return;
    const next: string[] = [];
    for (const f of Array.from(files).slice(0, 3)) {
      try {
        const url = await downscalePhotoToDataUrl(f);
        if (url) next.push(url);
      } catch {
        /* 单图失败跳过 */
      }
    }
    setCounterPhotos((prev) => [...prev, ...next].slice(0, 3));
  };

  const submitCounter = () =>
    wrap(async () => {
      const res = await fetch(`/api/disputes/${dispute.id}/counter-evidence`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ evidence: { text: counterText.trim(), photos: counterPhotos } }),
      });
      const j = (await res.json().catch(() => null)) as { error?: string } | null;
      return res.ok
        ? { ok: true, msg: "反证已提交，平台仲裁将结合双方证据审理。" }
        : { ok: false, msg: j?.error ?? "反证提交失败，请重试" };
    });

  const submitProposal = (ratioOverride?: number) =>
    wrap(async () => {
      const useRatio = ratioOverride ?? ratioNum;
      const res = await fetch(`/api/disputes/${dispute.id}/propose`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ratioPct: useRatio, reason: proposalReason || undefined }),
      });
      const j = (await res.json().catch(() => null)) as { error?: string; ratioPct?: number } | null;
      return res.ok
        ? { ok: true, msg: `和解方案已发出：退 ${j?.ratioPct ?? useRatio}%，等待对方在 48 小时内回应。` }
        : { ok: false, msg: j?.error ?? "提议提交失败，请重试" };
    });

  const respond = (action: "accept" | "reject") =>
    wrap(async () => {
      const res = await fetch(`/api/disputes/${dispute.id}/respond-proposal`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const j = (await res.json().catch(() => null)) as { error?: string } | null;
      return res.ok
        ? { ok: true, msg: action === "accept" ? "和解已达成，资金已按比例结算至双方钱包。" : "已拒绝该方案，争议继续走平台仲裁。" }
        : { ok: false, msg: j?.error ?? "响应失败，请重试" };
    });

  const askJudge = async () => {
    setJudgeBusy(true);
    setJudgeText("");
    try {
      const res = await fetch("/api/judge", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          reason: "result-mismatch",
          evidence: evidenceText(dispute.evidence) || dispute.reason,
          responderText: evidenceText(dispute.responderEvidence),
          amountYuan,
          promiseHints: [],
        }),
      });
      const j = (await res.json().catch(() => null)) as {
        verdict?: { refundPct?: number; rationale?: string; replyScript?: string };
        error?: string;
      } | null;
      if (!res.ok || !j?.verdict) {
        setJudgeText(j?.error ?? "AI 建议暂时不可用，可直接填写比例提议。");
        return;
      }
      const pct = j.verdict.refundPct ?? 0;
      setJudgeText(`${j.verdict.rationale ?? ""}建议退款比例约 ${pct}%${j.verdict.replyScript ? `。${j.verdict.replyScript}` : ""}`);
      if (pct > 0) setRatioText(String(Math.min(pct, cap)));
    } catch {
      setJudgeText("AI 建议暂时不可用，可直接填写比例提议。");
    } finally {
      setJudgeBusy(false);
    }
  };

  const inputCls =
    "min-h-[44px] w-full rounded-2xl border border-[var(--color-duo-swan)] bg-white px-3.5 text-base text-[var(--color-duo-eel)] outline-none focus:border-[var(--color-duo-blue)] disabled:opacity-50";
  const btnCls =
    "inline-flex min-h-[44px] items-center justify-center rounded-full bg-[var(--color-duo-green)] px-4 text-sm font-bold text-neutral-900 shadow-sm disabled:opacity-40";
  const ghostCls =
    "inline-flex min-h-[44px] items-center justify-center rounded-full border border-[var(--color-duo-swan)] bg-white px-4 text-sm font-medium text-[var(--color-duo-blue-ink)] shadow-sm disabled:opacity-40";

  return (
    <section className="space-y-4 rounded-3xl border border-amber-300 bg-amber-50 p-5" data-testid="dispute-center" id="dispute-center">
      <header className="flex flex-wrap items-center gap-2">
        <h2 className="flex items-center gap-1.5 text-base font-bold text-amber-900"><Scale className="size-5" aria-hidden="true" />争议协商与举证中心</h2>
        {otherUserId && onBlockRequest && (
          <button
            type="button"
            data-testid="dispute-block-btn"
            onClick={onBlockRequest}
            className="ml-auto inline-flex min-h-[36px] items-center gap-1 rounded-full border border-red-300 bg-white px-3 text-xs font-bold text-red-700 active:scale-[0.98]"
          >
            <Ban className="size-3.5" aria-hidden="true" />
            拉黑对方
          </button>
        )}
        {/* 第3A刀：拉黑旁投诉入口（otherUserId 由父层按双方身份算出） */}
        <ComplaintReportButton targetUserId={otherUserId ?? null} contractId={contractId} testId="dispute-complaint-btn" />
        <span className="rounded-full bg-white px-2.5 py-0.5 text-[11px] font-bold text-amber-800 border border-amber-200">
          {dispute.status === "OPEN" ? "协商/举证中（款项冻结）" : dispute.status === "RESOLVED" ? "已结案" : dispute.status}
        </span>
        {dispute.channel && (
          <span className="rounded-full bg-white px-2.5 py-0.5 text-[11px] text-amber-700 border border-amber-200">
            {dispute.channel} 通道
          </span>
        )}
      </header>
      <p className="text-sm leading-6 text-amber-900">
        争议原因：{dispute.reason}
        {isInitiator ? "（由你发起）" : ""}
      </p>

      {err && <p className="rounded-2xl bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">{err}</p>}
      {note && <p className="rounded-2xl bg-white px-3 py-2 text-sm text-[var(--color-duo-blue-ink)]" role="status">{note}</p>}

      <div>
        <h3 className="text-sm font-bold text-amber-900">证据时间轴</h3>
        <ol className="mt-2 space-y-1.5 text-sm leading-6 text-[var(--color-duo-eel)]">
          <li>· 协议成立：合同金额 ¥{amountYuan.toFixed(2)} 已平台暂存平台保障（{stageLabel}）</li>
          <li>· 争议发起（{dispute.createdAt.slice(0, 10)}）：{dispute.reason}</li>
          <li>· 发起方举证：{evidenceText(dispute.evidence) || "尚未补充文字举证"}</li>
          <li>· 对方反证：{evidenceText(dispute.responderEvidence) || "尚未提交"}</li>
          {pending && dispute.proposal && (
            <li>· 和解提议：退 {dispute.proposal.ratio ?? "—"}%（¥{(dispute.proposal.amount ?? 0).toFixed(2)}），{dispute.proposal.expiresAt ? `截止 ${dispute.proposal.expiresAt.slice(0, 16).replace("T", " ")}` : ""}</li>
          )}
          {dispute.status === "RESOLVED" && <li>· 结案：{dispute.resolution ?? "已按裁决/和解结算"}</li>}
        </ol>
      </div>

      {dispute.status === "OPEN" && (
        <>
          <div className="rounded-2xl bg-white p-4">
            <h3 className="text-sm font-bold text-[var(--color-duo-eel)]">补充反证（文字 + 图片）</h3>
            <textarea
              aria-label="反证文字"
              value={counterText}
              onChange={(e) => setCounterText(e.target.value)}
              rows={3}
              placeholder="把你的说法、时间点、凭证说明写在这里…"
              className={inputCls + " mt-2 resize-y whitespace-normal break-words"}
            />
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <input ref={photoInputRef} type="file" accept="image/*" multiple className="hidden" onChange={(e) => void onPickPhotos(e.target.files)} />
              <button type="button" className={ghostCls} onClick={() => photoInputRef.current?.click()}>
                <Camera className="mr-1 inline size-4" aria-hidden="true" />加图片（最多 3 张）
              </button>
              {counterPhotos.length > 0 && <span className="text-xs text-[var(--color-duo-wolf)]">已选 {counterPhotos.length} 张</span>}
            </div>
            <button type="button" disabled={busy || (!counterText.trim() && counterPhotos.length === 0)} onClick={() => void submitCounter()} className={btnCls + " mt-3"} data-testid="counter-submit">
              提交反证
            </button>
          </div>

          {pending ? (
            <div className="rounded-2xl bg-white p-4" data-testid="proposal-card">
              <h3 className="text-sm font-bold text-[var(--color-duo-eel)]">和解方案（待你回应）</h3>
              <p className="mt-1 text-sm leading-6 text-[var(--color-duo-wolf)]">
                退 {dispute.proposal?.ratio ?? "—"}% ≈ ¥{(dispute.proposal?.amount ?? 0).toFixed(2)}
                {dispute.proposal?.reason ? `，理由：${dispute.proposal.reason}` : ""}
                {dispute.proposal?.by === myId ? "（这是你的提议，等对方回应）" : ""}
              </p>
              {dispute.proposal?.by !== myId && (
                <div className="mt-2 flex flex-wrap gap-2">
                  <button type="button" disabled={busy} onClick={() => setAcceptOpen(true)} className={btnCls} data-testid="proposal-accept">
                    接受和解方案
                  </button>
                  <button type="button" disabled={busy} onClick={() => void respond("reject")} className={ghostCls} data-testid="proposal-reject">
                    拒绝并继续平台仲裁
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div className="rounded-2xl bg-white p-4" data-testid="proposal-form">
              <h3 className="text-sm font-bold text-[var(--color-duo-eel)]">提议部分退款和解</h3>
              <p className="mt-1 text-xs text-[var(--color-duo-wolf)]">
                按退款比例提议（上限 {cap}%），对方同意后即按比例结算结案；拒绝则继续平台仲裁。
              </p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <button type="button" disabled={judgeBusy} onClick={() => void askJudge()} className={ghostCls}>
                  {judgeBusy ? "AI 思考中…" : (<span className="inline-flex items-center gap-1"><Sparkles className="size-4" aria-hidden="true" />问问 AI 小法官</span>)}
                </button>
                {dispute.aiSuggestion?.ratio != null && (
                  <span className="flex flex-wrap items-center gap-1.5 text-xs text-[var(--color-duo-blue-ink)]">
                    <span>
                      规则建议退款约 {dispute.aiSuggestion.ratio}%{dispute.aiSuggestion.rationale ? `：${dispute.aiSuggestion.rationale}` : ""}
                    </span>
                    {/* 模块10 采纳 AI 调解方案：直接以建议比例发提议，对方同意即自动按和解结算结案 */}
                    <button
                      type="button"
                      data-testid="dispute-ai-adopt"
                      disabled={busy}
                      onClick={() => void submitProposal(dispute.aiSuggestion?.ratio ?? undefined)}
                      className="inline-flex min-h-[32px] items-center rounded-full bg-[var(--color-duo-blue)] px-3 font-bold text-white disabled:opacity-50"
                    >
                      <Sparkles className="mr-1 inline size-4" aria-hidden="true" />采纳 AI 调解方案（退 {dispute.aiSuggestion.ratio}%）
                    </button>
                  </span>
                )}
              </div>
              {judgeText && <p className="mt-2 text-xs leading-5 text-[var(--color-duo-blue-ink)]">{judgeText}</p>}
              <div className="mt-3 grid gap-2 sm:grid-cols-2">
                <label className="block text-xs font-medium text-[var(--color-duo-wolf)]">
                  退款比例 %
                  <input aria-label="和解退款比例" inputMode="decimal" value={ratioText} onChange={(e) => setRatioText(e.target.value.replace(/[^\d.]/g, ""))} placeholder={`0–${cap}`} className={inputCls + " mt-1"} />
                </label>
                <label className="block text-xs font-medium text-[var(--color-duo-wolf)]">
                  方案说明（可选）
                  <input aria-label="方案说明" value={proposalReason} onChange={(e) => setProposalReason(e.target.value)} placeholder="如：迟到致误工，退三成" className={inputCls + " mt-1"} />
                </label>
              </div>
              {ratioNum > 0 && (
                <p className="mt-2 text-xs text-[var(--color-duo-wolf)]">
                  对方接受后将退 ¥{proposalAmount.toFixed(2)} 给下单人，余款按规则结算给服务方。
                </p>
              )}
              <button type="button" disabled={busy || !(ratioNum >= 0) || ratioText === ""} onClick={() => void submitProposal()} className={btnCls + " mt-3"} data-testid="proposal-submit">
                发出和解提议
              </button>
            </div>
          )}
        </>
      )}

      <ConfirmDialog
        open={acceptOpen}
        title="确认接受和解方案？"
        body={`接受后将按退 ${dispute.proposal?.ratio ?? "—"}%（¥${(dispute.proposal?.amount ?? 0).toFixed(2)}）立即结算结案，争议关闭、款项按比例划转。`}
        confirmLabel="确认接受并结算"
        cancelLabel="再想想"
        onConfirm={() => {
          setAcceptOpen(false);
          void respond("accept");
        }}
        onCancel={() => setAcceptOpen(false)}
      />
    </section>
  );
}
