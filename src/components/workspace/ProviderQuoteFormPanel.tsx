"use client";

/**
 * 服务者报价表单面板（双边匹配第 3 切片自 ProviderView 外拆）：
 * 金额/说明输入、AI 建议区间与一键采用、净得预览、AI 帮写、提交/撤回与状态行全部保留原 testid 与交互；
 * 面板上方新增 AI 接单副驾洞察卡（接口返回 copilot 时展开，可一键填入说明草稿后自由修改）。
 */
import { useEffect, useState } from "react";
import { Bot, Sparkles } from "lucide-react";
import { formatYuan } from "@/lib/format";
import { hallNetPreviewFor } from "@/lib/hall/net-preview";
import type { CommissionPolicy } from "@/base/pricing/commission";
import type { ProviderOrderCopilot } from "@/base/matching/provider-copilot";

export interface QuoteFormDemand {
  id: string;
  title: string;
  description: string | null;
  price: number | null;
  budget: number | null;
  distanceKm?: number | null;
  quoteMode?: "A1" | "A2" | "B";
  focus?: { scene?: string | null; tags?: string[] } | null;
}

interface QuoteAdvice { minYuan: number; maxYuan: number; recommendedYuan: number; floorYuan: number }

export interface ProviderQuoteFormPanelProps {
  demand: QuoteFormDemand;
  quoteAmountText: string;
  onAmountChange: (v: string) => void;
  quoteMsgText: string;
  onMessageChange: (v: string) => void;
  quoteBusy: boolean;
  myQuoteStatus: string | null;
  commissionPolicy: CommissionPolicy | null;
  onSubmit: () => void;
  onWithdraw: () => void;
  onWriteError: (msg: string) => void;
}

export default function ProviderQuoteFormPanel(props: ProviderQuoteFormPanelProps) {
  const { demand: d, quoteAmountText, onAmountChange, quoteMsgText, onMessageChange, quoteBusy, myQuoteStatus, commissionPolicy, onSubmit, onWithdraw, onWriteError } = props;
  const [quoteAdvice, setQuoteAdvice] = useState<QuoteAdvice | null>(null);
  const [quoteWriteBusy, setQuoteWriteBusy] = useState(false);
  const [copilot, setCopilot] = useState<ProviderOrderCopilot | null>(null);

  // 展开报价窗时取服务端估价区间 + 副驾洞察（确定性卡，失败静默不阻断手填）
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const r = await fetch("/api/pricing/estimate", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            category: d.focus?.scene ?? d.title,
            note: d.description ?? "",
            distanceKm: d.distanceKm ?? undefined,
            guidedValues: {},
            extras: [],
          }),
        });
        const j = (await r.json().catch(() => null)) as { suggestion?: QuoteAdvice } | null;
        if (!cancelled && r.ok && j?.suggestion) setQuoteAdvice(j.suggestion);
      } catch {
        /* 智囊不可用不阻断手填报价 */
      }
      try {
        const r = await fetch("/api/provider/quote-advice", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ demandId: d.id, distanceKm: d.distanceKm ?? undefined, copilotOnly: true }),
        });
        const j = (await r.json().catch(() => null)) as { copilot?: ProviderOrderCopilot } | null;
        if (!cancelled && r.ok && j?.copilot) setCopilot(j.copilot);
      } catch {
        /* 副驾不可用不阻断手填报价 */
      }
    })();
    return () => { cancelled = true; };
  }, [d.id, d.title, d.description, d.focus?.scene, d.distanceKm]);

  const netAmount = Number(quoteAmountText);
  const net = netAmount > 0 ? hallNetPreviewFor(d as Parameters<typeof hallNetPreviewFor>[0], netAmount, commissionPolicy) : null;

  const handleAiWrite = () => {
    setQuoteWriteBusy(true);
    void (async () => {
      try {
        const r = await fetch("/api/provider/quote-advice", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ demandId: d.id, distanceKm: d.distanceKm ?? undefined }),
        });
        const j = (await r.json().catch(() => null)) as { message?: string; copilot?: ProviderOrderCopilot } | null;
        if (j?.copilot) setCopilot(j.copilot);
        if (r.ok && j?.message) onMessageChange(j.message);
        else onWriteError("AI 帮写失败，请手填方案说明");
      } catch {
        onWriteError("AI 帮写失败，请手填方案说明");
      } finally {
        setQuoteWriteBusy(false);
      }
    })();
  };

  return (
    <div className="w-64 space-y-2 rounded-2xl border border-[var(--color-duo-swan)] bg-[var(--color-duo-polar)] p-3 sm:w-72" data-testid="quote-form">
      {copilot && (
        <div className="space-y-1.5 rounded-2xl border border-[var(--color-duo-green)] bg-white px-3 py-2.5" data-testid="provider-copilot-card">
          <p className="flex flex-wrap items-center gap-1.5 text-xs font-black text-[var(--color-duo-eel)]">
            <Sparkles className="size-3.5 text-[var(--color-duo-green-ink)]" aria-hidden="true" />
            AI 接单副驾洞察
            {(copilot.fitLabel === "高度契合" || copilot.fitLabel === "良好匹配") && (
              <span className="rounded-full bg-[var(--color-duo-green)] px-2 py-0.5 text-[10px] font-bold text-[var(--color-duo-eel)]">
                {copilot.fitLabel} · {copilot.fitScore} 分
              </span>
            )}
          </p>
          {copilot.matchedStrengths.length > 0 && (
            <p className="text-xs leading-relaxed text-[var(--color-duo-wolf)]">口碑强项：{copilot.matchedStrengths.join("、")}</p>
          )}
          {copilot.tabooHighlights.length > 0 && (
            <ul className="space-y-0.5 text-xs leading-relaxed text-[var(--color-duo-wolf)]">
              {copilot.tabooHighlights.map((line) => (
                <li key={line}>行前必看：{line}</li>
              ))}
            </ul>
          )}
          <p className="text-[11px] leading-relaxed text-[var(--color-duo-wolf)]">{copilot.priceTip}</p>
          <button
            type="button"
            data-testid="provider-copilot-fill"
            onClick={() => onMessageChange(copilot.suggestedReply)}
            className="inline-flex min-h-[32px] items-center rounded-full bg-[var(--color-duo-blue-mist)] px-3 text-xs font-bold text-[var(--color-duo-blue-ink)]"
          >
            填入专业说明（可修改）
          </button>
        </div>
      )}
      <input
        aria-label="报价金额（元）"
        data-testid="quote-amount-input"
        inputMode="decimal"
        value={quoteAmountText}
        onChange={(e) => onAmountChange(e.target.value.replace(/[^\d.]/g, ""))}
        placeholder="报价金额（元）"
        className="min-h-[44px] w-full rounded-2xl border border-[var(--color-duo-swan)] bg-white px-3 text-base text-[var(--color-duo-eel)] outline-none focus:border-[var(--color-duo-blue)]"
      />
      {quoteAdvice && (
        <div className="rounded-2xl bg-[var(--color-duo-blue-mist)] px-3 py-2 text-xs leading-5 text-[var(--color-duo-blue-ink)]" data-testid="quote-ai-advice">
          <span>
            <Bot className="mr-1 inline size-3.5" aria-hidden="true" />AI 建议报价区间 ¥{quoteAdvice.minYuan}–¥{quoteAdvice.maxYuan}（建议价 ¥{quoteAdvice.recommendedYuan} · 平台地板 ¥{quoteAdvice.floorYuan}）
          </span>
          <button
            type="button"
            data-testid="quote-ai-adopt"
            onClick={() => onAmountChange(String(quoteAdvice.recommendedYuan))}
            className="ml-1.5 inline-flex min-h-[32px] items-center rounded-full bg-[var(--color-duo-blue)] px-3 font-bold text-white"
          >
            一键采用
          </button>
        </div>
      )}
      {netAmount > 0 && net && (
        <p className="text-xs font-bold text-[var(--color-duo-green-ink)]" data-testid="quote-net-preview">
          扣除平台服务费 {formatYuan(net.fee)}（约 {Math.round(net.rate * 1000) / 10}%）后，您预计实得 {formatYuan(net.net)}
        </p>
      )}
      <input
        aria-label="报价说明"
        data-testid="quote-message-input"
        value={quoteMsgText}
        onChange={(e) => onMessageChange(e.target.value)}
        placeholder="方案说明（工期/材料/优势）"
        className="min-h-[44px] w-full rounded-2xl border border-[var(--color-duo-swan)] bg-white px-3 text-base text-[var(--color-duo-eel)] outline-none focus:border-[var(--color-duo-blue)]"
      />
      <button
        type="button"
        data-testid="quote-ai-write"
        disabled={quoteWriteBusy}
        onClick={handleAiWrite}
        className="inline-flex min-h-[36px] items-center rounded-full bg-[var(--color-duo-blue-mist)] px-3 text-xs font-bold text-[var(--color-duo-blue-ink)] disabled:opacity-50"
      >
        {quoteWriteBusy ? "AI 撰写中…" : (<span className="inline-flex items-center gap-1"><Sparkles className="size-3.5" aria-hidden="true" />AI 帮写专业接单方案</span>)}
      </button>
      <div className="flex flex-wrap gap-1.5">
        <button
          type="button"
          data-testid="quote-submit"
          disabled={quoteBusy}
          onClick={onSubmit}
          className="inline-flex min-h-[44px] items-center rounded-full bg-[var(--color-duo-green)] px-4 text-sm font-bold text-neutral-900 shadow-sm hover:brightness-105 disabled:opacity-50"
        >
          {quoteBusy ? "提交中…" : d.quoteMode === "B" ? "提交报价" : "报价并接单（待买家确认）"}
        </button>
        {d.quoteMode === "B" && myQuoteStatus === "pending" && (
          <button
            type="button"
            onClick={onWithdraw}
            className="inline-flex min-h-[44px] items-center rounded-full border border-red-300 bg-white px-3 text-xs font-bold text-red-700 hover:bg-red-50"
          >
            撤回报价
          </button>
        )}
      </div>
      {d.quoteMode === "B" && myQuoteStatus && (
        <p className="text-[11px] text-[var(--color-duo-wolf)]">
          当前报价状态：{myQuoteStatus === "pending" ? "待买家选定（可更新或撤回）" : myQuoteStatus === "withdrawn" ? "已撤回（可重新提交）" : myQuoteStatus}
        </p>
      )}
      {d.quoteMode === "A2" && (
        <p className="text-[11px] leading-4 text-[var(--color-duo-wolf)]">将按您的报价生成待确认合同，买家确认后锁付；拒绝则合同作废、单子回大厅。</p>
      )}
    </div>
  );
}
