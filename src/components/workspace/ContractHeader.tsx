"use client";

import { DEMAND_STATUS_LABELS, FUND_STATUS_LABELS, NEGOTIATION_LABELS, formatCountdown, UNKNOWN_STATUS_LABEL } from "./status-labels";
import { Bot, FileText, MessagesSquare, Monitor, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { formatYuan } from "@/lib/format";
import { DEFAULT_COMMISSION_POLICY } from "@/base/pricing/commission";
import FamilyProxyPayBanner from "./FamilyProxyPayBanner";
import DigitalIdBadge from "./DigitalIdBadge";
import { useContractBag } from "./contract-workspace-shared";

export default function ContractHeader() {
  const { contract, demandStatus, chatUnread, demandTitle, names, setTrustUserId, exactAddressShow, onlineOnlyShow, publicAreaShow, addressHidden, err, busy, nowMs, contractId, user, loadAll, terms, isProvider, isParty, isDev, isMockPay, payConfigMissing, amountLabel, deadlineMs, doDevExpire, fund, neg, STEP_LABELS, stepCurrent, versionLabel, sourceLabel, fmtStamp, nextHint, primarySituation, activeTab, setActiveTab } = useContractBag();
  return (
    <>
<nav aria-label="面包屑" className="flex min-h-[44px] items-center gap-1.5 text-sm text-[var(--color-duo-wolf)]">
        <Link href="/" className="text-[var(--color-duo-blue-ink)] hover:underline">工作台</Link>
        <span aria-hidden>/</span>
        <Link href="/workspace" className="text-[var(--color-duo-blue-ink)] hover:underline">我的合同</Link>
        <span aria-hidden>/</span>
        <span className="font-medium text-[var(--color-duo-eel)]">智能协议详情</span>
      </nav>

      {/* 22B 紧凑吸顶状态条：状态徽 + 金额 + 下一步指引 + 聊天未读快速切 Tab（主引导已收敛至情境主卡，UI 第 3 刀删重复跳转钮） */}
      <div className="sticky top-16 z-40 flex flex-wrap items-center gap-2 rounded-2xl border border-[var(--color-duo-swan)] bg-white/90 px-4 py-2.5 shadow-sm backdrop-blur-xl" data-testid="contract-sticky-bar">
        <span className="rounded-full bg-[var(--color-duo-blue-mist)] px-3 py-1 text-xs font-bold text-[var(--color-duo-blue-ink)]">{FUND_STATUS_LABELS[fund] ?? UNKNOWN_STATUS_LABEL}</span>
        <span className="text-sm font-black text-[var(--color-duo-eel)]">¥{terms.amountYuan ?? contract.amount ?? "—"}</span>
        <span className="min-w-0 flex-1 truncate text-sm text-[var(--color-duo-wolf)]">{nextHint}</span>
        <button
          type="button"
          data-testid="contract-sticky-chat"
          onClick={() => setActiveTab("chat")}
          aria-label="查看双方沟通"
          className="relative inline-flex min-h-[44px] items-center gap-1.5 rounded-full border border-[var(--color-duo-swan)] bg-white px-3.5 text-sm font-bold text-[var(--color-duo-blue-ink)] shadow-sm"
        >
          <MessagesSquare className="size-4" aria-hidden="true" />沟通
          {chatUnread > 0 && (
            <span data-testid="contract-chat-unread-badge" className="absolute -right-1 -top-1 flex min-h-5 min-w-5 items-center justify-center rounded-full bg-red-600 px-1 text-[10px] font-black text-white">
              {chatUnread > 99 ? "99+" : chatUnread}
            </span>
          )}
        </button>
      </div>

      {/* 22B 当前情境主卡：唯一最焦点下一步（UI 第 3 刀起为全屏唯一主引导钮） */}
      <section className="rounded-2xl border border-[var(--color-duo-green)]/40 bg-[var(--color-duo-polar)] p-4" data-testid="contract-primary-card">
        <h2 className="flex items-center gap-1.5 text-base font-bold text-[var(--color-duo-green-ink)]"><ShieldCheck className="size-5" aria-hidden="true" />{primarySituation.title}</h2>
        <p className="mt-1 text-sm leading-6 text-[var(--color-duo-wolf)]">{primarySituation.desc}</p>
        <button
          type="button"
          data-testid="contract-primary-card-btn"
          onClick={() => setActiveTab(primarySituation.tab)}
          className="mt-3 inline-flex min-h-[44px] items-center rounded-full bg-[var(--color-duo-blue)] px-4 text-sm font-bold text-white shadow-sm active:scale-[0.98]"
        >
          {primarySituation.cta}
        </button>
      </section>

      {/* 第2-2B刀：防伪电子工牌紧凑挂载（大字核验信息，供开门交叉比对） */}
      {isParty && <DigitalIdBadge contractId={contractId} />}

      {/* 22B 四 Tab 分流主内容 */}
      <div className="grid grid-cols-2 gap-1.5 rounded-2xl border border-[var(--color-duo-swan)] bg-white p-1.5 shadow-sm sm:flex sm:flex-wrap" role="tablist" aria-label="合同内容分区">
        {([["fulfill", "服务与验收"], ["protocol", "协议与补充项目质保"], ["chat", "双方沟通"], ["safety", "安全与售后"]] as const).map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={activeTab === key}
            data-testid={`contract-tab-${key}`}
            onClick={() => setActiveTab(key)}
            className={`inline-flex min-h-[44px] w-full items-center justify-center rounded-full px-2 text-center text-sm transition-colors sm:w-auto sm:px-4 ${
              activeTab === key
                ? "bg-[var(--color-duo-eel)] font-bold text-white shadow-sm"
                : "text-[var(--color-duo-wolf)] hover:bg-[var(--color-duo-polar)]"
            }`}
          >
            {label}
            {key === "chat" && chatUnread > 0 && (
              <span data-testid="contract-tab-unread-badge" className="ml-1.5 flex min-h-5 min-w-5 items-center justify-center rounded-full bg-red-600 px-1 text-[10px] font-black text-white">
                {chatUnread > 99 ? "99+" : chatUnread}
              </span>
            )}
          </button>
        ))}
      </div>

      <section className="rounded-2xl border border-[var(--color-duo-swan)] bg-white p-5 shadow-sm">
        {/* 8A 进度条：按实际状态驱动的纯展示（不可点，非导航控件） */}
        <p className="text-[11px] font-medium text-[var(--color-duo-hare)]">流程进度</p>
        <ol className="flex gap-1 overflow-x-auto pb-2" aria-label="合同进度">
          {STEP_LABELS.map((label, i) => {
            const done = stepCurrent === 5 || i < stepCurrent;
            const current = i === stepCurrent;
            return (
              <li key={label} aria-current={current ? "step" : undefined} className="flex shrink-0 items-center gap-1">
                <span
                  className={`flex h-6 w-6 items-center justify-center rounded-full text-xs font-bold ${
                    done
                      ? "bg-[var(--color-duo-green)] text-neutral-900"
                      : current
                        ? "bg-[var(--color-duo-blue)] text-white"
                        : "bg-[var(--color-duo-polar)] text-[var(--color-duo-hare)]"
                  }`}
                >
                  {done ? "✓" : i + 1}
                </span>
                <span className={`whitespace-nowrap text-sm ${current ? "font-bold text-[var(--color-duo-eel)]" : done ? "text-[var(--color-duo-blue-ink)]" : "text-[var(--color-duo-hare)]"}`}>
                  {label}
                </span>
                {i < STEP_LABELS.length - 1 && <span aria-hidden className="px-0.5 text-[var(--color-duo-hare)]">→</span>}
              </li>
            );
          })}
        </ol>
        <p className="pb-3 text-sm text-[var(--color-duo-blue-ink)]">{nextHint}</p>
        <div className="flex flex-wrap items-start gap-3 border-t border-[var(--color-duo-swan)] pt-4">
          <div className="min-w-0 flex-1">
            <h1 className="text-xl font-bold text-[var(--color-duo-eel)]">{terms.title || demandTitle || "服务订单"}</h1>
            <p className="mt-1 text-sm text-[var(--color-duo-wolf)]">
              合同金额 <span className="font-bold text-[var(--color-duo-eel)]">¥{terms.amountYuan ?? contract.amount ?? "—"}</span>
              {" · "}
              {FUND_STATUS_LABELS[fund] ?? UNKNOWN_STATUS_LABEL}
              {" · "}
              {NEGOTIATION_LABELS[neg] ?? UNKNOWN_STATUS_LABEL}
              {demandStatus && <> · 需求状态：{DEMAND_STATUS_LABELS[demandStatus] ?? UNKNOWN_STATUS_LABEL}</>}
            </p>
            <p className="mt-1 text-[11px] leading-4 text-[var(--color-duo-hare)]" data-testid="contract-stamps">
              电子协议存证编号 OTC-{String(contract.id).slice(0, 8).toUpperCase()}
              {contract.created_at ? ` · 建约 ${fmtStamp(contract.created_at as string)}` : ""}
              {` · 下单人确认 ${fmtStamp(contract.agreed_by_customer_at as string | null) ?? "待确认"}`}
              {` · 服务方确认 ${fmtStamp(contract.agreed_by_provider_at as string | null) ?? "待确认"}`}
            </p>
            <p className="mt-1 text-xs text-[var(--color-duo-wolf)]">
              下单人：
              <button
                type="button"
                data-testid="trust-entry-customer"
                onClick={() => contract.customer_id && setTrustUserId(contract.customer_id)}
                className="font-bold text-[var(--color-duo-blue-ink)] underline"
              >
                {names[contract.customer_id ?? ""] ?? "—"}
              </button>
              {" · 服务方："}
              <button
                type="button"
                data-testid="trust-entry-provider"
                onClick={() => contract.provider_id && setTrustUserId(contract.provider_id)}
                className="font-bold text-[var(--color-duo-blue-ink)] underline"
              >
                {names[contract.provider_id ?? ""] ?? "—"}
              </button>
            </p>
            {onlineOnlyShow ? (
              <p className="mt-1 flex items-center gap-1 text-xs font-bold text-[var(--color-duo-blue-ink)]" data-testid="contract-online-only"><Monitor className="size-4" aria-hidden="true" />纯线上远程交付（无地址服务）</p>
            ) : exactAddressShow ? (
              <p className="mt-1 text-xs text-[var(--color-duo-wolf)]" data-testid="contract-exact-address">
                服务地址（仅双方可见）：{exactAddressShow}
              </p>
            ) : addressHidden ? (
              <p className="mt-1 text-xs text-[var(--color-duo-wolf)]" data-testid="contract-address-hidden">
                服务商圈：{publicAreaShow ?? "已隐藏"}（出于隐私安全保护，精确门牌已自动隐藏）
              </p>
            ) : null}
            {isProvider && (
              <p className="mt-1 text-xs font-medium text-[var(--color-duo-blue-ink)]">
                接单确认与服务约定（源自下单人要约 · AI 辅助整理条款）
                {fund === "PENDING_HELD" &&
                  ` · 已接单，等待下单人付款到平台暂存${contract.amount ? `（完成后预计结算 ${formatYuan((Number(contract.amount) - (terms.commission?.commissionYuan ?? Number(contract.amount) * (terms.commission?.effectiveRate ?? terms.commission?.platform ?? 0))))}${terms.commission?.capped ? `，抽佣已按单笔封顶 ¥${DEFAULT_COMMISSION_POLICY.capYuanPerOrder}` : ""}）` : ""}`}
              </p>
            )}
          </div>
          <span className="flex flex-wrap items-center gap-1.5">
            <span
              className={`rounded-full px-3 py-1 text-xs font-bold ${
                neg === "LOCKED"
                  ? "bg-[var(--color-duo-green)] text-neutral-900"
                  : "bg-[var(--color-duo-blue-mist)] text-[var(--color-duo-blue-ink)]"
              }`}
              data-testid="contract-version-label"
            >
              {versionLabel}
            </span>
            <span className="rounded-full bg-[var(--color-duo-polar)] px-3 py-1 text-xs font-medium text-[var(--color-duo-wolf)]">
              {sourceLabel}
            </span>
            <span className="rounded-full bg-[var(--color-duo-blue-mist)] px-3 py-1 text-xs font-medium text-[var(--color-duo-blue-ink)]">
              {terms.generatedBy === "llm" ? (
                <span className="inline-flex items-center gap-1"><Bot className="size-3.5" aria-hidden="true" />AI 生成协议草案</span>
              ) : (
                <span className="inline-flex items-center gap-1"><FileText className="size-3.5" aria-hidden="true" />平台标准协议</span>
              )}
            </span>
          </span>
        </div>

        {fund === "PENDING_HELD" && deadlineMs && (
          <div className="mt-4 flex flex-wrap items-center gap-3 rounded-2xl bg-amber-50 px-4 py-3">
            <span className="text-sm text-amber-900">付款倒计时</span>
            <span className={`font-mono text-xl font-bold ${nowMs > 0 && deadlineMs - nowMs <= 0 ? "text-red-700" : "text-amber-900"}`}>
              {nowMs > 0 ? formatCountdown(deadlineMs - nowMs) : "计算中…"}
            </span>
            <span className="text-xs text-amber-800">超时未付款将自动作废合同，并把需求释放回大厅。</span>
          </div>
        )}
        {isDev && isParty && fund === "PENDING_HELD" && (
          <p className="mt-1 text-right">
            <button
              onClick={() => void doDevExpire()}
              disabled={busy === "dev-expire"}
              className="text-[11px] text-amber-600 underline hover:text-amber-800 disabled:opacity-50"
            >
              开发工具：立即过期（仅本地）
            </button>
          </p>
        )}

        {err && <p className="mt-3 rounded-lg bg-red-50 px-4 py-3 text-sm text-red-800">{err}</p>}
        {!isParty && user && (<p className="mt-3 rounded-lg bg-[var(--color-duo-polar)] px-4 py-3 text-sm text-[var(--color-duo-wolf)]">您是旁观者，仅可查看协议内容，操作按钮不对您开放。</p>)}<FamilyProxyPayBanner contractId={contractId} amountLabel={amountLabel} isMockPay={isMockPay} payConfigMissing={payConfigMissing} onPaid={() => void loadAll()} />
      </section>
    </>
  );
}
