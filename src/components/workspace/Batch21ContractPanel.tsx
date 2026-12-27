"use client";

/**
 * 批21 合同页附加面板（纯加法挂载）：纯线上证据态/修改余量、温和安灯暂停、服务方主动自赔、
 * 私密再约问卷、72h 助力开启与守信确认、保险理赔证据包导出。父页零改动经回调外状态隔离。
 */
import { useEffect, useState } from "react";

interface EvidenceAccess {
  isRemote: boolean;
  watermarkLocked: boolean;
  canDownloadOriginal: boolean;
  maxFreeRevisions: number | null;
  revisionsUsed: number;
  revisionsRemaining: number | null;
  paused: boolean;
}

export default function Batch21ContractPanel(props: {
  contractId: string;
  isProvider: boolean;
  isCustomer: boolean;
  fundStatus: string | null | undefined;
}) {
  const { contractId, isProvider, isCustomer, fundStatus } = props;
  const [access, setAccess] = useState<EvidenceAccess | null>(null);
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

  return (
    <section className="space-y-3 rounded-3xl border border-[var(--color-duo-swan)] bg-white p-5 shadow-sm" data-testid="batch21-contract-panel">
      {access?.isRemote && (
        <p className="text-sm font-bold leading-6 text-[var(--color-duo-blue-ink)]" data-testid="remote-revisions-remaining">
          纯线上远程单 · 剩余免费修改 {access.revisionsRemaining ?? 0} 次（共 {access.maxFreeRevisions ?? 3} 次，退回整改逐次递减）
          {access.watermarkLocked ? " · 交付凭证为防盗水印预览态，放款后解锁原文件" : " · 交付原文件已解锁"}
        </p>
      )}

      {held && (
        <div className="space-y-2">
          <p className="text-sm font-bold text-[var(--color-duo-eel)]">⏸️ 温和安灯暂停</p>
          {access?.paused ? (
            <button
              type="button"
              className="rounded-full bg-[var(--color-duo-blue-ink)] px-4 py-2 text-sm font-bold text-white disabled:opacity-60"
              data-testid="contract-resume-btn"
              disabled={busy}
              onClick={async () => {
                const j = await post(`/api/contracts/${contractId}/pause`, { action: "resume" });
                if (j) {
                  setMsg(`已恢复作业，本次暂停 ${Number(j.pauseMinutes ?? 0)} 分钟，计时已顺延`);
                  refreshAccess();
                }
              }}
            >
              恢复作业
            </button>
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
                    setMsg("已暂停履约与自动放款时钟，双方确认恢复后继续");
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

      {isProvider && held && (
        <div className="space-y-2">
          <p className="text-sm font-bold text-[var(--color-duo-eel)]">🤝 主动诚意补偿（¥10~¥50，接受即免违约扣分）</p>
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
                if (j) setMsg("主动补偿已发出，等待买家确认收下谅解");
              }}
            >
              主动诚意补偿
            </button>
          </div>
        </div>
      )}

      {isCustomer && held && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-bold text-[var(--color-duo-eel)]">服务方主动补偿：</span>
          <button
            type="button"
            className="rounded-full bg-emerald-600 px-4 py-2 text-sm font-bold text-white disabled:opacity-60"
            data-testid="goodwill-accept-btn"
            disabled={busy}
            onClick={async () => {
              const j = await post(`/api/contracts/${contractId}/goodwill`, { action: "accept" });
              if (j) setMsg("已收下谅解，补偿到账，服务方免本次违约扣分");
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
              if (j) setMsg("已婉拒本次主动补偿");
            }}
          >
            婉拒
          </button>
        </div>
      )}

      {isCustomer && settled && (
        <div className="space-y-2">
          <p className="text-sm font-bold text-[var(--color-duo-eel)]">
            🔒 <span className="font-semibold">仅平台风控可见私密问卷</span>：抛开星级，下次还愿优先约 TA 吗？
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
          <div className="flex flex-wrap items-center gap-2">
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
              开启 72 小时助力
            </button>
            {boostToken && (
              <a className="text-sm font-bold text-[var(--color-duo-blue-ink)] underline" data-testid="boost-share-link" href={`/boost/${boostToken}`}>
                查看助力页 /boost/{boostToken.slice(0, 6)}…
              </a>
            )}
          </div>
        </div>
      )}

      {isProvider && settled && (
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

      {(held || settled) && (
        <button
          type="button"
          className="rounded-full border border-[var(--color-duo-swan)] px-4 py-2 text-sm font-bold disabled:opacity-60"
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
          🛡️ 一键导出保险理赔证据包
        </button>
      )}

      {msg && <p className="text-sm font-medium text-[var(--color-duo-blue-ink)]">{msg}</p>}
    </section>
  );
}
