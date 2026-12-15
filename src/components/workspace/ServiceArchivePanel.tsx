"use client";

/**
 * 批18 我的服务档案：汇总本人已结算历史（脱敏服务方/质保态/保养建议），
 * 到期条目高亮温柔提醒并可一键关闭（dismissal 台账幂等），直通复约/AI 定制。
 */
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { CalendarClock, FolderOpen, RefreshCw, Sparkles, X } from "lucide-react";

interface ArchiveEntryView {
  contractId: string;
  category: string;
  settledAt: string | null;
  daysSince: number | null;
  cycleDays: number;
  nextSuggestedAt: string | null;
  due: boolean;
  dismissed: boolean;
  warrantyState: "in" | "expired" | "none";
  providerLabel: string;
}

export default function ServiceArchivePanel() {
  const [entries, setEntries] = useState<ArchiveEntryView[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [busyId, setBusyId] = useState("");

  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/profile/service-archive", { cache: "no-store" });
      const j = (await r.json().catch(() => null)) as { entries?: ArchiveEntryView[] } | null;
      if (r.ok && j?.entries) setEntries(j.entries);
    } catch {
      /* 档案加载失败保持空态 */
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    queueMicrotask(() => {
      void load();
    });
  }, [load]);

  const dismiss = async (contractId: string) => {
    setBusyId(contractId);
    try {
      const r = await fetch("/api/profile/service-archive", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "dismiss", contractId }),
      });
      if (r.ok) await load();
    } catch {
      /* 关闭失败保持原状 */
    } finally {
      setBusyId("");
    }
  };

  if (!loaded) return null;

  return (
    <section className="rounded-3xl border border-[var(--color-duo-swan)] bg-white p-5 shadow-sm" data-testid="service-archive-section">
      <h2 className="flex items-center gap-2 text-base font-bold text-[var(--color-duo-eel)]">
        <FolderOpen className="size-5 text-[var(--color-duo-blue-ink)]" aria-hidden="true" />
        📁 我的服务档案
      </h2>
      {entries.length === 0 ? (
        <p className="mt-2 text-sm leading-6 text-[var(--color-duo-wolf)]" data-testid="service-archive-empty">
          还没有已结算的服务记录——完成第一单后，这里会自动沉淀服务档案与保养提醒。
        </p>
      ) : (
        <ul className="mt-3 space-y-2.5">
          {entries.map((e) => (
            <li
              key={e.contractId}
              data-testid={`archive-entry-${e.contractId}`}
              className={`rounded-2xl border p-3.5 ${
                e.due ? "border-amber-300 bg-amber-50" : "border-[var(--color-duo-swan)] bg-[var(--color-duo-polar)]"
              }`}
            >
              <p className="flex flex-wrap items-center gap-2 text-sm font-bold text-[var(--color-duo-eel)]">
                <span>{e.category}</span>
                <span className="text-xs font-normal text-[var(--color-duo-hare)]">
                  {e.settledAt ? new Date(e.settledAt).toLocaleDateString("zh-CN") : ""} · 服务方 {e.providerLabel}
                </span>
                {e.warrantyState === "in" && (
                  <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-bold text-emerald-800">质保中</span>
                )}
                {e.warrantyState === "expired" && (
                  <span className="rounded-full bg-zinc-200 px-2 py-0.5 text-[11px] font-bold text-zinc-600">质保已过</span>
                )}
              </p>
              {e.cycleDays > 0 && e.daysSince != null && (
                <p className="mt-1 flex items-center gap-1.5 text-xs leading-5 text-[var(--color-duo-wolf)]">
                  <CalendarClock className="size-3.5 shrink-0" aria-hidden="true" />
                  距结算已 {e.daysSince} 天
                  {e.nextSuggestedAt && <> · 建议下次保养：{new Date(e.nextSuggestedAt).toLocaleDateString("zh-CN")}</>}
                </p>
              )}
              {e.due && (
                <div className="mt-2" data-testid={`archive-due-${e.contractId}`}>
                  <p className="text-sm font-bold text-amber-900">
                    距上次【{e.category}】已过去 {e.daysSince} 天，要再次约老熟人吗？
                  </p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    <Link
                      href={`/?rebook=${e.contractId}`}
                      data-testid={`archive-rebook-${e.contractId}`}
                      className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full bg-[var(--color-duo-green)] px-4 text-sm font-bold text-neutral-900 shadow-sm active:scale-[0.98]"
                    >
                      <RefreshCw className="size-4" aria-hidden="true" /> 再次约 TA
                    </Link>
                    <Link
                      href="/"
                      data-testid={`archive-ai-${e.contractId}`}
                      className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full border border-[var(--color-duo-blue)] bg-white px-4 text-sm font-bold text-[var(--color-duo-blue-ink)] active:scale-[0.98]"
                    >
                      <Sparkles className="size-4" aria-hidden="true" /> AI 定制发新单
                    </Link>
                    <button
                      type="button"
                      data-testid={`archive-dismiss-${e.contractId}`}
                      disabled={busyId === e.contractId}
                      onClick={() => void dismiss(e.contractId)}
                      className="inline-flex min-h-[44px] items-center gap-1 rounded-full px-3 text-sm font-medium text-[var(--color-duo-hare)] disabled:opacity-50"
                    >
                      <X className="size-4" aria-hidden="true" /> 关闭本条提醒
                    </button>
                  </div>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
