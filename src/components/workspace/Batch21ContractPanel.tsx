"use client";

/**
 * 批21 合同页附加面板（22B 按业务归属拆双槽位，经 slot 分发）：
 * - slot="fulfill"（服务 Tab）：纯线上证据态/修改余量、温和安灯暂停、服务方主动自赔（含买家待确认双钮自隐）、理赔包；
 * - slot="safety"（安全售后 Tab）：私密再约问卷、72h 助力开启与守信确认、理赔包；
 * - slot 缺省（历史全量）：两槽位合一渲染（零回归）；
 * 无对应业务时整面板自隐（PENDING 态不留空框）。
 */
import { useEffect, useState } from "react";
import { HeartHandshake, Lock, Pause, ShieldCheck } from "lucide-react"; import { usePlatformFeatures } from "./usePlatformFeatures";

interface EvidenceAccess {
  isRemote: boolean;
  watermarkLocked: boolean;
  canDownloadOriginal: boolean;
  maxFreeRevisions: number | null;
  revisionsUsed: number;
  revisionsRemaining: number | null;
  paused: boolean;
  pauseInitiatedByMe?: boolean;
  resumeRequested?: boolean;
  resumeRequestedByMe?: boolean;
}

interface PendingGoodwill {
  id: string;
  amount_yuan: number;
  apology: string;
  status: string;
  created_at: string;
}

export default function Batch21ContractPanel(props: {
  contractId: string;
  isProvider: boolean;
  isCustomer: boolean;
  fundStatus: string | null | undefined;
  slot?: "fulfill" | "safety";
}) {
  const { contractId, isProvider, isCustomer, fundStatus, slot } = props; const features = usePlatformFeatures();
  const [access, setAccess] = useState<EvidenceAccess | null>(null);
  const [pendingGoodwill, setPendingGoodwill] = useState<PendingGoodwill | null>(null);
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const [pauseReason, setPauseReason] = useState("");
  const [goodwillAmount, setGoodwillAmount] = useState("20");
  const [goodwillApology, setGoodwillApology] = useState("");
  const [boostToken, setBoostToken] = useState("");

  useEffect(() => {
    let alive = true;
    void fetch(`/api/contracts/${contractId}/evidence-access`)
      .then(async (r) => (r.ok ? ((await r.json()) as EvidenceAccess) : null))
      .then((j) => {
        if (alive && j) setAccess(j);
      })
      .catch(() => {});
    void fetch(`/api/contracts/${contractId}/goodwill`)
      .then(async (r) => (r.ok ? ((await r.json()) as { pending?: PendingGoodwill | null }) : null))
      .then((j) => {
        if (alive && j) setPendingGoodwill(j.pending ?? null);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [contractId]);

  const post = async (path: string, body: Record<string, unknown>) => {
    setBusy(true);
    try {
      const r = await fetch(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const j = (await r.json().catch(() => null)) as { error?: string } | null;
      if (!r.ok) {
        setMsg(j?.error ?? "操作失败，请稍后重试");
        return null;
      }
      return j as Record<string, unknown>;
    } catch {
      setMsg("网络异常，请稍后重试");
      return null;
    } finally {
      setBusy(false);
    }
  };

  const refreshAccess = () => {
    void fetch(`/api/contracts/${contractId}/evidence-access`)
      .then(async (r) => (r.ok ? ((await r.json()) as EvidenceAccess) : null))
      .then((j) => {
        if (j) setAccess(j);
      })
      .catch(() => {});
  };

  const settled = fundStatus === "SETTLED" || fundStatus === "COMPLETED";
  const held = fundStatus === "HELD";
  const showFulfill = slot === undefined || slot === "fulfill";
  const showSafety = slot === undefined || slot === "safety";

  const hasFulfillContent =
    showFulfill &&
    (Boolean(access?.isRemote) || held || (held && (settled || held)) );
  const hasSafetyContent =
    showSafety &&
    ((isCustomer && settled) || (isProvider && settled) || held || settled);
  if (!hasFulfillContent && !hasSafetyContent) return null;

  const showInsurance = held || settled;

  return (
    <section className="space-y-3 rounded-2xl border border-[var(--color-duo-swan)] bg-white p-5 shadow-sm" data-testid="batch21-contract-panel">
      {showFulfill && access?.isRemote && (
        <p className="text-sm font-bold leading-6 text-[var(--color-duo-blue-ink)]" data-testid="remote-revisions-remaining">
          纯线上远程单 · 剩余免费修改 {access.revisionsRemaining ?? 0} 次（共 {access.maxFreeRevisions ?? 3} 次，退回整改逐次递减）
          {access.watermarkLocked ? " · 交付凭证为防盗水印预览态，放款后解锁原文件" : " · 交付原文件已解锁"}
        </p>
      )}

      {showFulfill && held && (
        <div className="space-y-2">
          <p className="flex items-center gap-1.5 text-sm font-bold text-[var(--color-duo-eel)]"><Pause className="size-4" aria-hidden="true" />温和安灯暂停</p>
          {access?.paused ? (
            <div className="space-y-1.5">
              <button
                type="button"
                className="rounded-full bg-[var(--color-duo-blue-ink)] px-4 py-2 text-sm font-bold text-white disabled:opacity-60"
                data-testid="contract-resume-btn"
                disabled={busy}
                onClick={async () => {
                  const j = await post(`/api/contracts/${contractId}/pause`, { action: "resume" });
                  if (j) {
                    if (j.awaitingConfirm === true || j.paused === true) {
                      setMsg("已请求恢复，等待对方确认恢复作业");
                    } else {
                      setMsg(`已恢复作业，本次暂停 ${Number(j.pauseMinutes ?? 0)} 分钟，计时已顺延`);
                    }
                    refreshAccess();
                  }
                }}
              >
                {access.pauseInitiatedByMe
                  ? access.resumeRequested
                    ? "已请求恢复（等待对方确认）"
                    : "请求恢复作业（待对方确认）"
                  : "确认恢复作业"}
              </button>
              {access.pauseInitiatedByMe ? (
                <p className="text-xs leading-5 text-[var(--color-duo-wolf)]">由你发起的暂停，需对方确认恢复后继续履约；平台管理员也可强行恢复。</p>
              ) : access.resumeRequested ? (
                <p className="text-xs leading-5 text-[var(--color-duo-wolf)]">对方已请求恢复，请点上方按钮确认，双方继续履约。</p>
              ) : null}
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <input
                className="min-w-52 flex-1 rounded-xl border border-[var(--color-duo-swan)] px-3 py-2 text-sm"
                placeholder="现场异常说明（必填）"
                data-testid="pause-reason-input"
                value={pauseReason}
                onChange={(e) => setPauseReason(e.target.value)}
              />
              <button
                type="button"
                className="rounded-full bg-amber-600 px-4 py-2 text-sm font-bold text-white disabled:opacity-60"
                data-testid="contract-pause-btn"
                disabled={busy}
                onClick={async () => {
                  const j = await post(`/api/contracts/${contractId}/pause`, { action: "pause", reason: pauseReason });
                  if (j) {
                    setMsg("已暂停服务与自动放款时钟，双方确认恢复后继续");
                    refreshAccess();
                  }
                }}
              >
                发起安灯暂停
              </button>
            </div>
          )}
        </div>
      )}

      {showFulfill && isProvider && held && (
        <div className="space-y-2">
          <p className="flex items-center gap-1.5 text-sm font-bold text-[var(--color-duo-eel)]"><HeartHandshake className="size-4" aria-hidden="true" />主动诚意补偿（¥10~¥50，接受即免违约扣分）</p>
          {pendingGoodwill ? (
            <p className="text-sm font-medium text-[var(--color-duo-wolf)]" data-testid="goodwill-pending-note">
              已发出 ¥{pendingGoodwill.amount_yuan} 主动补偿，等待买家确认收下谅解或婉拒。
            </p>
          ) : (
          <div className="flex flex-wrap items-center gap-2">
            <input
              className="w-24 rounded-xl border border-[var(--color-duo-swan)] px-3 py-2 text-sm"
              type="number"
              min={10}
              max={50}
              data-testid="goodwill-amount-input"
              value={goodwillAmount}
              onChange={(e) => setGoodwillAmount(e.target.value)}
            />
            <input
              className="min-w-52 flex-1 rounded-xl border border-[var(--color-duo-swan)] px-3 py-2 text-sm"
              placeholder="道歉说明（必填）"
              data-testid="goodwill-apology-input"
              value={goodwillApology}
              onChange={(e) => setGoodwillApology(e.target.value)}
            />
            <button
              type="button"
              className="rounded-full bg-[var(--color-duo-blue-ink)] px-4 py-2 text-sm font-bold text-white disabled:opacity-60"
              data-testid="goodwill-offer-btn"
              disabled={busy}
              onClick={async () => {
                const j = await post(`/api/contracts/${contractId}/goodwill`, {
                  action: "offer",
                  amountYuan: Number(goodwillAmount),
                  apology: goodwillApology,
                });
                if (j) {
                  setMsg("主动补偿已发出，等待买家确认收下谅解");
                  const g = (j.goodwill ?? null) as PendingGoodwill | null;
                  if (g) setPendingGoodwill(g);
                }
              }}
            >
              主动诚意补偿
            </button>
          </div>
          )}
        </div>
      )}

      {/* 22B：无待确认自赔时买家双钮彻底自隐（仅 pending 存在时渲染） */}
      {showFulfill && isCustomer && held && pendingGoodwill && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-bold text-[var(--color-duo-eel)]">
            服务方主动补偿 ¥{pendingGoodwill.amount_yuan}：{pendingGoodwill.apology ? `「${pendingGoodwill.apology}」` : ""}
          </span>
          <button
            type="button"
            className="rounded-full bg-emerald-600 px-4 py-2 text-sm font-bold text-white disabled:opacity-60"
            data-testid="goodwill-accept-btn"
            disabled={busy}
            onClick={async () => {
              const j = await post(`/api/contracts/${contractId}/goodwill`, { action: "accept" });
              if (j) {
                setMsg(j.transferred === false
                  ? "已收下谅解，补偿将在结算时发放，服务方免本次违约扣分"
                  : "已收下谅解，补偿已到账，服务方免本次违约扣分");
                setPendingGoodwill(null);
              }
            }}
          >
            收下谅解
          </button>
          <button
            type="button"
            className="rounded-full border border-[var(--color-duo-swan)] px-4 py-2 text-sm font-bold disabled:opacity-60"
            data-testid="goodwill-reject-btn"
            disabled={busy}
            onClick={async () => {
              const j = await post(`/api/contracts/${contractId}/goodwill`, { action: "reject" });
              if (j) {
                setMsg("已婉拒本次主动补偿");
                setPendingGoodwill(null);
              }
            }}
          >
            婉拒
          </button>
        </div>
      )}

      {showSafety && isCustomer && settled && (
        <div className="space-y-2">
          <p className="flex items-center gap-1.5 text-sm font-bold text-[var(--color-duo-eel)]">
            <Lock className="size-4" aria-hidden="true" /> <span className="font-semibold">仅平台风控可见私密问卷</span>：抛开星级，下次还愿优先约 TA 吗？
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className="rounded-full bg-[var(--color-duo-blue-ink)] px-4 py-2 text-sm font-bold text-white disabled:opacity-60"
              data-testid="reuse-survey-yes"
              disabled={busy}
              onClick={async () => {
                const j = await post(`/api/contracts/${contractId}/reuse-survey`, { wouldReuse: true });
                if (j) setMsg("私密问卷已提交（不会公开显示）");
              }}
            >
              愿意优先再约 TA
            </button>
            <button
              type="button"
              className="rounded-full border border-[var(--color-duo-swan)] px-4 py-2 text-sm font-bold disabled:opacity-60"
              data-testid="reuse-survey-no"
              disabled={busy}
              onClick={async () => {
                const j = await post(`/api/contracts/${contractId}/reuse-survey`, { wouldReuse: false });
                if (j) setMsg("私密问卷已提交（不会公开显示）");
              }}
            >
              不会优先再约
            </button>
          </div>
          {features.boost72hEntry && (
          <div className="rounded-2xl border border-[var(--color-duo-green)]/40 bg-[var(--color-duo-polar)] p-3" data-testid="boost-joy-card">
            <p className="text-sm font-bold text-[var(--color-duo-eel)]">服务满意 · 分享喜悦领平台回馈</p>
            <p className="mt-1 text-xs leading-5 text-[var(--color-duo-wolf)]">
              把这次好体验分享给亲友：TA 在 72 小时内下单，可享平台回馈助力立减。开启前会帮您核对四步——已结算付款到平台暂存、已过 2 小时冷静窗、您已完成本单评价、师傅已确认守信；还差哪一步，点了就会直接告诉您。
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <button
                type="button"
                className="rounded-full bg-emerald-600 px-4 py-2 text-sm font-bold text-white disabled:opacity-60"
                data-testid="boost-create-btn"
                disabled={busy}
                onClick={async () => {
                  const j = await post(`/api/contracts/${contractId}/boost-session`, { action: "create" });
                  const session = (j?.session ?? null) as { token?: string } | null;
                  if (session?.token) {
                    setBoostToken(session.token);
                    setMsg("72 小时助力已开启，分享给亲友为本单助力立减");
                  }
                }}
              >
                一键开启 · 分享喜悦
              </button>
              {boostToken && (
                <>
                  <a className="text-sm font-bold text-[var(--color-duo-blue-ink)] underline" data-testid="boost-share-link" href={`/boost/${boostToken}`}>
                    查看助力页 /boost/{boostToken.slice(0, 6)}…
                  </a>
                  <span className="text-xs text-[var(--color-duo-wolf)]">把链接发给亲友即可为本单助力</span>
                </>
              )}
            </div>
          </div>)}
        </div>
      )}

      {features.boost72hEntry && showSafety && isProvider && settled && (
        <button
          type="button"
          className="rounded-full border border-[var(--color-duo-swan)] px-4 py-2 text-sm font-bold disabled:opacity-60"
          data-testid="boost-confirm-trust-btn"
          disabled={busy}
          onClick={async () => {
            const j = await post(`/api/contracts/${contractId}/boost-session`, { action: "confirm_trust" });
            if (j) setMsg("已确认买家守信，助力窗可由买家开启");
          }}
        >
          确认买家守信（开启助力前置）
        </button>
      )}

      {showInsurance && (
        <button
          type="button"
          className="inline-flex items-center gap-1.5 rounded-full border border-[var(--color-duo-swan)] px-4 py-2 text-sm font-bold disabled:opacity-60"
          data-testid="insurance-export-btn"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            try {
              const r = await fetch(`/api/contracts/${contractId}/insurance-pack`);
              const j = (await r.json().catch(() => null)) as { error?: string; policyNo?: string } | null;
              if (!r.ok || !j) {
                setMsg(j?.error ?? "理赔包导出失败，请稍后重试");
                return;
              }
              const blob = new Blob([JSON.stringify(j, null, 2)], { type: "application/json" });
              const url = URL.createObjectURL(blob);
              const a = document.createElement("a");
              a.href = url;
              a.download = `insurance-pack-${j.policyNo ?? contractId}.json`;
              a.click();
              setTimeout(() => URL.revokeObjectURL(url), 1000);
              setMsg(`理赔证据包已导出（保单号 ${j.policyNo ?? ""}）`);
            } catch {
              setMsg("理赔包导出失败，请稍后重试");
            } finally {
              setBusy(false);
            }
          }}
        >
          <ShieldCheck className="size-4" aria-hidden="true" />一键导出保险理赔证据包
        </button>
      )}

      {msg && <p className="text-sm font-medium text-[var(--color-duo-blue-ink)]">{msg}</p>}
    </section>
  );
}
