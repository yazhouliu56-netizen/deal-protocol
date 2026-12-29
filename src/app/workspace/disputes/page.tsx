"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import DuoEmpty from "@/components/shared/DuoEmpty";
import { Scale } from "lucide-react";

interface DisputeListItem {
  id: string;
  source: string;
  contractId: string | null;
  title: string | null;
  reason: string;
  status: string;
  proposal: { ratio: number | null; amount: number | null; status: string | null; expiresAt?: string | null } | null;
  resolution?: string | null;
  createdAt: string;
}

/** 模块7 和解剩余时间文案（静态计算一次，足够列表场景提示）。 */
function proposalDeadlineText(expiresAt?: string | null): string {
  if (!expiresAt) return "";
  const leftMs = Date.parse(expiresAt) - Date.now();
  const stamp = expiresAt.slice(0, 16).replace("T", " ");
  if (!Number.isFinite(leftMs) || leftMs <= 0) return `和解已截止（${stamp}）`;
  const h = Math.floor(leftMs / 3600000);
  const left = h >= 24 ? `剩约 ${Math.floor(h / 24)} 天` : h >= 1 ? `剩约 ${h} 小时` : "剩约不足 1 小时";
  return `和解截止 ${stamp} · ${left}`;
}

const STATUS_LABEL: Record<string, string> = {
  OPEN: "协商/举证中",
  RESOLVED: "已结案",
  REJECTED: "已驳回",
  PENDING_REVIEW: "平台复核中",
  pending: "待处理（历史）",
  refunded: "已退款（历史）",
  force_settled: "已裁决放款（历史）",
};

export default function MyDisputesPage() {
  const [items, setItems] = useState<DisputeListItem[]>([]);
  const [err, setErr] = useState("");
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    setErr("");
    try {
      const res = await fetch("/api/disputes/list");
      if (!res.ok) {
        const j = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(j?.error ?? `加载失败（${res.status}）`);
      }
      setItems((await res.json()) as DisputeListItem[]);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "加载失败，请重试");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    queueMicrotask(() => {
      void load();
    });
  }, [load]);

  return (
    <div className="space-y-4" data-testid="my-disputes">
      <header>
        <h1 className="text-lg font-bold text-[var(--color-duo-eel)]">⚖️ 我的争议</h1>
        <p className="mt-0.5 text-xs text-[var(--color-duo-wolf)]">
          合同争议的协商、举证与裁决都在对应合同页的「争议协商与举证中心」处理；历史遗留争议只读留存。
        </p>
      </header>
      {err && (
        <p className="rounded-2xl bg-red-50 px-4 py-3 text-sm text-red-700" role="alert">
          {err}{" "}
          <button type="button" className="font-bold underline" onClick={() => void load()}>
            重试
          </button>
        </p>
      )}
      {loading ? (
        <p className="rounded-2xl bg-white px-4 py-8 text-center text-sm text-[var(--color-duo-wolf)] shadow-sm">正在加载争议列表…</p>
      ) : items.length === 0 ? (
        <DuoEmpty
          icon={Scale}
          desc="暂无争议记录。服务遇到问题时，可在合同详情页发起争议，平台会冻结款项并按证据裁决。"
          action="回到工作台"
          onAction={() => { window.location.href = "/"; }}
          testId="disputes-empty"
          launchTestId="disputes-empty-action"
        />
      ) : (
        <ul className="space-y-3">
          {items.map((d) => (
            <li key={d.id} className="rounded-3xl border border-[var(--color-duo-swan)] bg-white p-4 shadow-sm" data-testid="dispute-row">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-bold text-[var(--color-duo-eel)]">{d.title ?? "服务争议"}</span>
                <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-800">
                  {STATUS_LABEL[d.status] ?? d.status}
                </span>
                {d.source === "legacy" && (
                  <span className="rounded-full bg-[var(--color-duo-polar)] px-2 py-0.5 text-[11px] text-[var(--color-duo-wolf)]">历史记录</span>
                )}
                {d.proposal?.status === "pending" && (
                  <span className="rounded-full bg-[var(--color-duo-blue-mist)] px-2 py-0.5 text-[11px] font-medium text-[var(--color-duo-blue-ink)]">
                    和解提议待响应（退 {d.proposal.ratio ?? "—"}%{d.proposal.amount != null ? ` · ¥${d.proposal.amount.toFixed(2)}` : ""}）
                  </span>
                )}
              </div>
              <p className="mt-1 text-sm leading-6 text-[var(--color-duo-wolf)]">{d.reason}</p>
              {d.proposal?.status === "pending" && d.proposal.expiresAt && (
                <p className="mt-1 text-xs font-bold text-[var(--color-duo-blue-ink)]" data-testid="dispute-proposal-deadline">
                  {proposalDeadlineText(d.proposal.expiresAt)}
                </p>
              )}
              {d.status === "RESOLVED" && d.resolution && (
                <p className="mt-1.5 rounded-xl bg-[var(--color-duo-green-mist,var(--color-duo-blue-mist))] px-3 py-2 text-xs font-bold leading-5 text-[var(--color-duo-green-ink)]" data-testid="dispute-resolution">
                  最终裁决：{d.resolution}
                </p>
              )}
              <div className="mt-2 flex items-center justify-between gap-2">
                <span className="text-[11px] text-[var(--color-duo-hare)]">{d.createdAt.slice(0, 10)}</span>
                {d.contractId && (
                  <Link
                    href={`/workspace/contracts/${d.contractId}`}
                    className="inline-flex min-h-[44px] items-center rounded-full bg-[var(--color-duo-green)] px-4 text-sm font-bold text-neutral-900 shadow-sm"
                  >
                    去合同页处理
                  </Link>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
