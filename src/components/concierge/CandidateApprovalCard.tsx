"use client";

/**
 * 后台代谈候选审批卡（第 2 切片）：主线气泡下直显小肥肥推荐结论。
 * 首位突出脱敏昵称、安全徽章（实名/无犯罪/固定熟人）、理由标签与报价；
 * 其余候选默认折叠可展开切换；锁定走既有 select-quote 原子选标链路。
 */
import { useState } from "react";
import Link from "next/link";
import { BadgeCheck, Check, ChevronDown, MessageSquare, ShieldCheck, Star } from "lucide-react";
import type { CandidateApprovalPayload, CandidateQuoteLite } from "@/lib/concierge/types";

const TRANSITION = "all 300ms cubic-bezier(0.16, 1, 0.3, 1)" as const;

function Badges({ quote }: { quote: CandidateQuoteLite }) {
  return (
    <span className="flex flex-wrap gap-1.5">
      {quote.isFixedProvider && (
        <span className="inline-flex items-center gap-1 rounded-full bg-[var(--color-duo-green-light)] px-2 py-0.5 text-[10px] font-bold text-[var(--color-duo-green-ink)]">
          <Star className="size-3" aria-hidden="true" />
          家庭固定熟人
        </span>
      )}
      {quote.verified && (
        <span className="inline-flex items-center gap-1 rounded-full bg-[var(--color-duo-blue-mist)] px-2 py-0.5 text-[10px] font-bold text-[var(--color-duo-blue-ink)]">
          <BadgeCheck className="size-3" aria-hidden="true" />
          实名已核
        </span>
      )}
      {quote.hasPoliceClearance && (
        <span className="inline-flex items-center gap-1 rounded-full bg-[var(--color-duo-blue-mist)] px-2 py-0.5 text-[10px] font-bold text-[var(--color-duo-blue-ink)]">
          <ShieldCheck className="size-3" aria-hidden="true" />
          无犯罪证明已核
        </span>
      )}
    </span>
  );
}

export interface CandidateApprovalCardProps {
  payload: CandidateApprovalPayload;
  lockedContractId?: string | null;
  busy?: boolean;
  onLock: (quote: CandidateQuoteLite) => void;
  onOpenSideChat: (quote: CandidateQuoteLite) => void;
}

export default function CandidateApprovalCard({ payload, lockedContractId, busy = false, onLock, onOpenSideChat }: CandidateApprovalCardProps) {
  const [expanded, setExpanded] = useState(false);
  const [selectedId, setSelectedId] = useState(payload.topQuoteId);
  const top = payload.candidates[0];
  const selected = payload.candidates.find((c) => c.quoteId === selectedId) ?? top;
  if (!top || !selected) return null;

  const others = payload.candidates.filter((c) => c.quoteId !== top.quoteId);

  return (
    <section
      data-testid="concierge-candidate-card"
      className="w-full max-w-[560px] rounded-3xl border-2 border-[var(--color-duo-blue)] bg-white p-3 shadow-sm sm:ml-11"
      aria-label="小肥肥候选推荐审批卡"
    >
      <p className="flex items-center gap-1.5 text-base font-black text-[var(--color-duo-eel)]">
        <BadgeCheck className="size-5 text-[var(--color-duo-blue-ink)]" aria-hidden="true" />
        小肥肥已为您挑好人选
      </p>
      <p className="mt-0.5 truncate text-sm text-[var(--color-duo-wolf)]">「{payload.demandTitle}」共 {payload.quoteCount} 份待选报价，先看主推，再决定拍板。</p>

      <div className="mt-2 flex items-start gap-2.5 rounded-2xl bg-[var(--color-duo-polar)] p-3">
        <span
          aria-hidden="true"
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[var(--color-duo-green-light)] text-base font-black text-[var(--color-duo-green-ink)]"
        >
          {selected.displayName.charAt(0) || "服"}
        </span>
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-baseline gap-x-2">
            <span className="text-base font-black text-[var(--color-duo-eel)]">{selected.displayName}</span>
            {selected.quoteId === top.quoteId && (
              <span className="rounded-full bg-[var(--color-duo-green)] px-2 py-0.5 text-[10px] font-bold text-[var(--color-duo-eel)]">主推</span>
            )}
          </p>
          <div className="mt-1">
            <Badges quote={selected} />
          </div>
          {selected.reasons.length > 0 && (
            <p className="mt-1 text-xs leading-relaxed text-[var(--color-duo-wolf)]">{selected.reasons.join(" · ")}</p>
          )}
          {selected.softTags && selected.softTags.length > 0 && (
            <span className="mt-1.5 flex flex-wrap gap-1.5" data-testid="concierge-candidate-soft-tags">
              {selected.softTags.slice(0, 3).map((t) => (
                <span key={t} className="rounded-full border border-[var(--color-duo-green)] px-2 py-0.5 text-[10px] font-bold text-[var(--color-duo-green-ink)]">
                  {t}
                </span>
              ))}
            </span>
          )}
          {selected.aiSummary && (
            <p className="mt-1 text-xs leading-relaxed text-[var(--color-duo-wolf)]" data-testid="concierge-candidate-summary">
              {selected.aiSummary}
            </p>
          )}
          {selected.note && (
            <p className="mt-1.5 line-clamp-2 rounded-xl border border-[var(--color-duo-swan)] bg-[var(--color-duo-polar)] px-2.5 py-1.5 text-xs leading-relaxed text-[var(--color-duo-wolf)]" data-testid="candidate-quote-note">
              服务者留言：{selected.note}
            </p>
          )}
        </div>
        <p className="shrink-0 text-right">
          <span className="block text-[10px] font-bold text-[var(--color-duo-hare)]">报价</span>
          <span className="text-lg font-black text-[var(--color-duo-eel)]">¥{selected.quoteAmount}</span>
        </p>
      </div>

      {others.length > 0 && (
        <>
          <button
            type="button"
            data-testid="concierge-candidate-expand"
            aria-expanded={expanded}
            onClick={() => setExpanded((v) => !v)}
            className="mt-2 inline-flex min-h-[44px] items-center gap-1 rounded-full border border-[var(--color-duo-swan)] bg-white px-3.5 text-sm font-bold text-[var(--color-duo-blue-ink)]"
            style={{ transition: TRANSITION }}
          >
            {expanded ? "收起其余候选" : "展开对比其余候选报价"}
            <ChevronDown className="size-4" aria-hidden="true" style={{ transform: expanded ? "rotate(180deg)" : "rotate(0deg)", transition: TRANSITION }} />
          </button>
          {expanded && (
            <ul className="mt-2 space-y-1.5" data-testid="concierge-candidate-list">
              {others.map((c) => {
                const active = c.quoteId === selected.quoteId;
                return (
                  <li key={c.quoteId}>
                    <button
                      type="button"
                      data-testid="concierge-candidate-option"
                      aria-pressed={active}
                      disabled={!!lockedContractId}
                      onClick={() => setSelectedId(c.quoteId)}
                      className={`flex w-full items-center gap-2 rounded-2xl border px-3 py-2 text-left disabled:opacity-60 ${
                        active ? "border-[var(--color-duo-green)] bg-[var(--color-duo-green-light)]" : "border-[var(--color-duo-swan)] bg-white"
                      }`}
                      style={{ transition: TRANSITION }}
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-bold text-[var(--color-duo-eel)]">{c.displayName}</span>
                        <Badges quote={c} />
                        {c.note && (
                          <span className="mt-0.5 block line-clamp-2 text-[11px] leading-relaxed text-[var(--color-duo-wolf)]" data-testid="candidate-quote-note">
                            留言：{c.note}
                          </span>
                        )}
                      </span>
                      <span className="shrink-0 text-sm font-black text-[var(--color-duo-eel)]">¥{c.quoteAmount}</span>
                      {active && <Check className="size-4 shrink-0 text-[var(--color-duo-green-dark)]" aria-hidden="true" />}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}

      {!lockedContractId && payload.waitHint && (
        <p className="mt-3 rounded-2xl bg-[var(--color-duo-polar)] px-3 py-2 text-xs leading-relaxed text-[var(--color-duo-wolf)]" data-testid="concierge-candidate-wait-hint">
          {payload.waitHint}
        </p>
      )}

      {lockedContractId ? (
        <div className="mt-3 space-y-2">
          <p className="flex items-center gap-1.5 rounded-2xl bg-[var(--color-duo-green-light)] px-3 py-2 text-sm font-bold text-[var(--color-duo-green-ink)]" data-testid="concierge-candidate-locked">
            <Check className="size-4" aria-hidden="true" />
            已锁定 {selected.displayName}，合同已生成
          </p>
          <Link
            href={`/workspace/contracts/${lockedContractId}`}
            data-testid="concierge-contract-open-link"
            className="inline-flex min-h-[44px] w-full items-center justify-center rounded-2xl bg-[var(--color-duo-green)] px-4 text-sm font-black text-[var(--color-duo-eel)]"
          >
            立即核对合同并托管付款
          </Link>
        </div>
      ) : (
        <div className="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            data-testid="concierge-candidate-lock"
            disabled={busy}
            onClick={() => onLock(selected)}
            className="min-h-[44px] flex-1 rounded-2xl bg-[var(--color-duo-green)] px-4 text-sm font-black text-[var(--color-duo-eel)] disabled:opacity-40"
            style={{ transition: TRANSITION }}
          >
            {busy ? "正在锁定" : "就定这位，立即生成合同"}
          </button>
          <button
            type="button"
            data-testid="concierge-candidate-side"
            onClick={() => onOpenSideChat(selected)}
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-2xl border border-[var(--color-duo-swan)] bg-white px-3.5 text-sm font-bold text-[var(--color-duo-blue-ink)]"
            style={{ transition: TRANSITION }}
          >
            <MessageSquare className="size-4" aria-hidden="true" />
            拆出旁支小窗聊聊
          </button>
        </div>
      )}
    </section>
  );
}
