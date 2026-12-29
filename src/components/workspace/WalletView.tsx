"use client";

/**
 * 13A 服务方钱包页（/workspace/wallet）：资金三卡 + 收款账号绑定 + 提现试算/提交 + 收支流水。
 * 数据全部来自 /api/finance/overview 与 payout-accounts 接口；完整收款账号永不下发前端。
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { useSession } from "@/components/SessionProvider";
import { useRealtimeSync } from "@/lib/realtime/useRealtimeSync";
import ConfirmDialog from "./ConfirmDialog";
import DuoEmpty from "@/components/shared/DuoEmpty";
import { Inbox, Wallet } from "lucide-react";
import { formatYuan } from "@/lib/format"; import { usePlatformFeatures } from "./usePlatformFeatures";

interface FlowItem {
  id: string;
  amount: number;
  type: string;
  description: string | null;
  created_at: string;
  contractId: string | null;
  contractTitle: string | null;
}
interface WithdrawalItem {
  id: string;
  amount: number;
  channel: string;
  account: string;
  status: string;
  created_at: string;
  rejectReason?: string | null;
  payoutRef?: string | null;
  payoutRemark?: string | null;
  decidedAt?: string | null;
}
interface BuyerFlowItem {
  id: string;
  kind: string;
  label: string;
  signedAmount: number;
  ref: string | null;
  channel: string | null;
  created_at: string;
  contractId: string | null;
  title: string | null;
}
interface OverviewData {
  availableBalance: number;
  inEscrowAmount: number;
  totalEarned: number;
  pendingWithdrawAmount: number;
  flows: FlowItem[];
  withdrawals: WithdrawalItem[];
  buyer?: {
    escrowPaidTotal: number;
    escrowLockedAmount: number;
    refundedTotal: number;
    flows: BuyerFlowItem[];
  };
}
interface PayoutAccount {
  id: string;
  channel: string;
  holderName: string;
  maskedAccount: string;
  bankName: string | null;
  isDefault: boolean;
}
interface FeePreview {
  fee: number;
  net: number;
  desc: string;
}

const CHANNEL_LABEL: Record<string, string> = { ALIPAY: "支付宝", WECHAT: "微信支付", BANK: "银行卡" };

export default function WalletView() {
  const { user } = useSession(); const features = usePlatformFeatures();
  const [overview, setOverview] = useState<OverviewData | null>(null);
  const [accounts, setAccounts] = useState<PayoutAccount[]>([]);
  const [loadErr, setLoadErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  // 模块7 双视图：接单钱包与提现 ⇄ 消费与退款账单（纯买家不必整页长滚）
  const [walletTab, setWalletTab] = useState<"earn" | "spend">("earn");

  const [selectedAccountId, setSelectedAccountId] = useState("");
  const [amountText, setAmountText] = useState("");
  const [feeState, setFeeState] = useState<{ key: string; fee: FeePreview } | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);

  const [bindChannel, setBindChannel] = useState("ALIPAY");
  const [bindHolder, setBindHolder] = useState("");
  const [bindAccount, setBindAccount] = useState("");
  const [bindBank, setBindBank] = useState("");

  const amount = useMemo(() => Number(amountText), [amountText]);
  const selectedAccount = accounts.find((a) => a.id === selectedAccountId) ?? accounts.find((a) => a.isDefault) ?? accounts[0];

  const loadAll = useCallback(async () => {
    setLoadErr("");
    try {
      const [ovRes, accRes] = await Promise.all([
        fetch("/api/finance/overview"),
        fetch("/api/finance/payout-accounts"),
      ]);
      if (!ovRes.ok) {
        const j = (await ovRes.json().catch(() => null)) as { error?: string } | null;
        throw new Error(j?.error ?? `资金概览加载失败（${ovRes.status}）`);
      }
      const ov = (await ovRes.json()) as { data: OverviewData };
      setOverview(ov.data);
      if (accRes.ok) {
        const acc = (await accRes.json()) as { accounts: PayoutAccount[] };
        setAccounts(acc.accounts ?? []);
        const def = (acc.accounts ?? []).find((a) => a.isDefault) ?? (acc.accounts ?? [])[0];
        if (def) setSelectedAccountId(def.id);
      }
    } catch (e) {
      setLoadErr(e instanceof Error ? e.message : "加载失败，请重试");
    }
  }, []);

  useEffect(() => {
    // 微任务延后首拉：避开 set-state-in-effect 同步级联（与卡片定位信号同口径）。
    queueMicrotask(() => {
      void loadAll();
    });
  }, [loadAll]);

  // 批21 双边活水实时汇总（绩效预期加奖率/匿名金额榜 + 需求守信回馈水位；独立拉取不侵入 loadAll）
  const [feedbackSummary, setFeedbackSummary] = useState<{
    perf: { expectedRatePct: number; myPerfectCount: number; anonymousTop: Array<{ alias: string; amountYuan: number }> };
    demand: { balanceYuan: number; valve: { paused: boolean; level: string }; message: string };
  } | null>(null);
  useEffect(() => {
    let alive = true;
    void fetch("/api/feedback/week-summary")
      .then(async (r) => (r.ok ? await r.json() : null))
      .then((j) => {
        if (alive && j) setFeedbackSummary(j as typeof feedbackSummary);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  // 13B 钱包实时：放款入账/提现状态变化自动刷新余额卡（管理员终审后秒级可见）。
  useRealtimeSync({
    channelName: `wallet:${user?.id ?? "anon"}`,
    subscriptions: user?.id
      ? [
          { table: "provider_wallets", filter: `provider_id=eq.${user.id}` },
          { table: "withdrawal_requests", filter: `provider_id=eq.${user.id}` },
        ]
      : [],
    onChange: () => {
      void loadAll();
    },
    enabled: !!user?.id,
  });

  // 手续费实时试算（防抖 400ms；金额/渠道变化即刷新；展示值按当前键匹配，过期结果不显示）。
  const feeKey = selectedAccount && amount > 0 ? `${amount}:${selectedAccount.channel}` : "";
  const fee = feeState && feeState.key === feeKey ? feeState.fee : null;
  useEffect(() => {
    if (!selectedAccount || !(amount > 0)) return;
    const key = feeKey;
    const t = setTimeout(() => {
      void fetch(`/api/finance/withdraw/fee?amount=${amount}&method=${selectedAccount.channel}`)
        .then(async (r) => {
          if (!r.ok) return;
          const j = (await r.json()) as FeePreview;
          setFeeState({ key, fee: { fee: j.fee, net: j.net, desc: j.desc } });
        })
        .catch(() => {});
    }, 400);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- feeKey 已含 amount+channel，effect 以键为源
  }, [feeKey]);

  const submitBind = async () => {
    setMsg(null);
    setBusy(true);
    try {
      const res = await fetch("/api/finance/payout-accounts", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          channel: bindChannel,
          holderName: bindHolder,
          accountNo: bindAccount,
          bankName: bindChannel === "BANK" ? bindBank : undefined,
          isDefault: accounts.length === 0,
        }),
      });
      const j = (await res.json().catch(() => null)) as { error?: string; account?: PayoutAccount } | null;
      if (!res.ok || !j?.account) {
        setMsg({ ok: false, text: j?.error ?? "绑定失败，请检查输入后重试" });
        return;
      }
      setMsg({ ok: true, text: `收款账号已绑定：${CHANNEL_LABEL[j.account.channel] ?? j.account.channel} ${j.account.maskedAccount}` });
      setBindHolder("");
      setBindAccount("");
      setBindBank("");
      void loadAll();
    } catch {
      setMsg({ ok: false, text: "网络异常，绑定失败，请重试" });
    } finally {
      setBusy(false);
    }
  };

  const setDefault = async (id: string) => {
    const res = await fetch("/api/finance/payout-accounts", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id, isDefault: true }),
    });
    if (res.ok) void loadAll();
  };

  const removeAccount = async (id: string) => {
    const res = await fetch(`/api/finance/payout-accounts?id=${id}`, { method: "DELETE" });
    if (res.ok) {
      setMsg({ ok: true, text: "收款账号已删除" });
      void loadAll();
    }
  };

  const submitWithdraw = async () => {
    setConfirmOpen(false);
    if (!selectedAccount || !(amount > 0)) return;
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch("/api/finance/withdraw", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ amount, payoutAccountId: selectedAccount.id }),
      });
      const j = (await res.json().catch(() => null)) as { error?: string; success?: boolean } | null;
      if (!res.ok || !j?.success) {
        setMsg({ ok: false, text: j?.error ?? "提现提交失败" });
        return;
      }
      setMsg({ ok: true, text: "提现申请已提交，等待管理员审核打款" });
      setAmountText("");
      void loadAll();
    } catch {
      setMsg({ ok: false, text: "网络异常，提现提交失败，请重试" });
    } finally {
      setBusy(false);
    }
  };

  const cardCls = "rounded-3xl border border-[var(--color-duo-swan)] bg-white p-4 shadow-sm";
  const inputCls =
    "min-h-[44px] w-full rounded-2xl border border-[var(--color-duo-swan)] bg-white px-3.5 text-base text-[var(--color-duo-eel)] outline-none focus:border-[var(--color-duo-blue)] disabled:opacity-50";
  const btnCls =
    "inline-flex min-h-[44px] items-center justify-center rounded-full bg-[var(--color-duo-green)] px-4 text-sm font-bold text-neutral-900 shadow-sm disabled:opacity-40";

  return (
    <div className="space-y-4" data-testid="wallet-view">
      <header>
        <h2 className="flex items-center gap-1.5 text-lg font-bold text-[var(--color-duo-eel)]"><Wallet className="size-5 text-[var(--color-duo-blue-ink)]" aria-hidden="true" />我的钱包</h2>
        <p className="mt-0.5 text-xs text-[var(--color-duo-wolf)]">
          合同款先到平台暂存，验收放款后实时进入可提现余额；提现经管理员审核后打款，手续费从到账金额中扣除。
        </p>
      </header>

      {loadErr && (
        <p className="rounded-2xl bg-red-50 px-4 py-3 text-sm text-red-700" role="alert">
          {loadErr}{" "}
          <button type="button" className="font-bold underline" onClick={() => void loadAll()}>
            重试
          </button>
        </p>
      )}
      {msg && (
        <p
          className={`rounded-2xl px-4 py-3 text-sm ${msg.ok ? "bg-[var(--color-duo-blue-mist)] text-[var(--color-duo-blue-ink)]" : "bg-red-50 text-red-700"}`}
          role="status"
        >
          {msg.text}
        </p>
      )}

      {/* 模块7 双视图切换 */}
      <div className="flex w-full rounded-full border border-[var(--color-duo-swan)] bg-[var(--color-duo-polar)] p-1 text-sm sm:w-auto" role="tablist" aria-label="钱包视图切换">
        <button
          type="button"
          role="tab"
          aria-selected={walletTab === "earn"}
          data-testid="wallet-tab-earn"
          onClick={() => setWalletTab("earn")}
          className={`min-h-[44px] flex-1 rounded-full px-4 py-2 transition-colors sm:flex-none ${walletTab === "earn" ? "bg-[var(--color-duo-green)] font-bold text-neutral-900 shadow-sm" : "text-[var(--color-duo-wolf)] hover:bg-white"}`}
        >
          接单钱包与提现
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={walletTab === "spend"}
          data-testid="wallet-tab-spend"
          onClick={() => setWalletTab("spend")}
          className={`min-h-[44px] flex-1 rounded-full px-4 py-2 transition-colors sm:flex-none ${walletTab === "spend" ? "bg-[var(--color-duo-eel)] font-bold text-white shadow-sm" : "text-[var(--color-duo-wolf)] hover:bg-white"}`}
        >
          消费与退款账单
        </button>
      </div>

      {walletTab === "earn" && (
        <>
      <section className="grid gap-3 sm:grid-cols-3" data-testid="wallet-cards">
        <div className={cardCls}>
          <p className="text-xs text-[var(--color-duo-wolf)]">平台保障暂存中</p>
          <p className="mt-1 text-2xl font-bold text-[var(--color-duo-eel)]" data-testid="wallet-escrow">
            ¥{overview ? overview.inEscrowAmount.toFixed(2) : "—"}
          </p>
          <p className="mt-0.5 text-[11px] text-[var(--color-duo-hare)]">合同平台暂存中、待验收放款的金额合计</p>
        </div>
        <div className={cardCls}>
          <p className="text-xs text-[var(--color-duo-wolf)]">可提现余额</p>
          <p className="mt-1 text-2xl font-bold text-[var(--color-duo-green-ink)]" data-testid="wallet-available">
            ¥{overview ? overview.availableBalance.toFixed(2) : "—"}
          </p>
          <p className="mt-0.5 text-[11px] text-[var(--color-duo-hare)]">
            累计实得 ¥{overview ? overview.totalEarned.toFixed(2) : "—"}
          </p>
        </div>
        <div className={cardCls}>
          <p className="text-xs text-[var(--color-duo-wolf)]">提现处理中</p>
          <p className="mt-1 text-2xl font-bold text-[var(--color-duo-eel)]" data-testid="wallet-pending">
            ¥{overview ? overview.pendingWithdrawAmount.toFixed(2) : "—"}
          </p>
          <p className="mt-0.5 text-[11px] text-[var(--color-duo-hare)]">已提交、等待审核打款的金额</p>
        </div>
      </section>

      {/* 批21 服务质量绩效激励（supply_perf 周结池实时预期）+ 本周守信回馈余量条；22B 收为紧凑可展开细条 */}
      {features.perfIncentiveEntry && (<section className={cardCls} data-testid="wallet-perf-card">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-base font-bold text-[var(--color-duo-eel)]">服务质量绩效激励（每周一结算）</h3>
          {feedbackSummary && (
            <p data-testid="wallet-perf-expected-rate" className="text-sm text-[var(--color-duo-eel)]">
              当前预期绩效加奖率 <b>{feedbackSummary.perf.expectedRatePct}%</b>
            </p>
          )}
        </div>
        {feedbackSummary ? (
          <details className="mt-1.5" data-testid="wallet-perf-details">
            <summary className="inline-flex min-h-[44px] cursor-pointer items-center rounded-full border border-[var(--color-duo-swan)] bg-white px-3.5 text-xs font-bold text-[var(--color-duo-blue-ink)] shadow-sm">
              展开本周绩效明细
            </summary>
            <div className="mt-2 space-y-1.5 text-sm leading-6 text-[var(--color-duo-eel)]">
              <p>
                本周我的完美单 <b>{feedbackSummary.perf.myPerfectCount}</b> 单
                <span className="text-[var(--color-duo-wolf)]">（全优完单即按成交额占比参与本周周结池，无单人封顶）</span>
              </p>
              {feedbackSummary.perf.anonymousTop.length > 0 && (
                <p data-testid="wallet-perf-anon-top" className="text-[var(--color-duo-wolf)]">
                  本周全优金额榜（匿名）：{feedbackSummary.perf.anonymousTop.map((t) => `${t.alias} ¥${t.amountYuan}`).join(" · ")}
                </p>
              )}
            </div>
          </details>
        ) : (
          <p className="mt-2 text-sm text-[var(--color-duo-wolf)]">绩效汇总加载中…</p>
        )}
      </section>)}

      <section className={cardCls} data-testid="wallet-feedback-bar">
        <h3 className="text-base font-bold text-[var(--color-duo-eel)]">本周守信回馈余量</h3>
        {feedbackSummary ? (
          <div className="mt-2" data-testid="wallet-feedback-balance">
            <div className="h-3 w-full overflow-hidden rounded-full bg-[var(--color-duo-polar)]">
              <div
                className={`h-full rounded-full ${feedbackSummary.demand.valve.paused ? "bg-red-400" : "bg-emerald-500"}`}
                style={{ width: `${Math.min(100, Math.max(0, (feedbackSummary.demand.balanceYuan / 500) * 100))}%` }}
              />
            </div>
            <p className="mt-1.5 text-sm text-[var(--color-duo-eel)]">
              实时余量 <b>¥{feedbackSummary.demand.balanceYuan}</b>
              {feedbackSummary.demand.valve.paused ? ` · ${feedbackSummary.demand.message}` : " · 助力立减进行时（余量实时注入恢复）"}
            </p>
          </div>
        ) : (
          <p className="mt-2 text-sm text-[var(--color-duo-wolf)]">回馈余量加载中…</p>
        )}
      </section>

      <section className={cardCls} data-testid="withdraw-card">
        <h3 className="text-base font-bold text-[var(--color-duo-eel)]">申请提现</h3>
        {accounts.length === 0 ? (
          <p className="mt-2 text-sm leading-6 text-[var(--color-duo-wolf)]">
            还没有绑定收款账号——先在下方绑定支付宝/微信/银行卡，再发起提现。
          </p>
        ) : (
          <div className="mt-3 space-y-3">
            <label className="block text-xs font-medium text-[var(--color-duo-wolf)]">
              收款账号
              <select
                aria-label="收款账号"
                value={selectedAccount?.id ?? ""}
                onChange={(e) => setSelectedAccountId(e.target.value)}
                className={inputCls + " mt-1"}
              >
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {CHANNEL_LABEL[a.channel] ?? a.channel} · {a.holderName} · {a.maskedAccount}
                    {a.isDefault ? "（默认）" : ""}
                  </option>
                ))}
              </select>
            </label>
            <label className="block text-xs font-medium text-[var(--color-duo-wolf)]">
              提现金额（元）
              <input
                aria-label="提现金额"
                data-testid="withdraw-amount"
                inputMode="decimal"
                value={amountText}
                onChange={(e) => setAmountText(e.target.value.replace(/[^\d.]/g, ""))}
                placeholder={overview ? `最多可提 ${formatYuan(overview.availableBalance)}（最低 ¥10）` : "输入金额（最低 ¥10）"}
                className={inputCls + " mt-1"}
              />
            </label>
            <p className="text-[11px] text-[var(--color-duo-hare)]">单笔最低 ¥10、上限 ¥50,000；需选择已绑定的收款账号。</p>
            {fee && amount > 0 && (
              <p className="rounded-2xl bg-[var(--color-duo-polar)] px-3 py-2 text-xs leading-5 text-[var(--color-duo-wolf)]" data-testid="fee-preview" role="status">
                提现 {formatYuan(amount)} − 手续费 {formatYuan(fee.fee)}（{fee.desc}）= 预计到账{" "}
                <b className="text-[var(--color-duo-green-ink)]">{formatYuan(fee.net)}</b>
                {selectedAccount?.channel === "BANK" ? "，银行卡预计 1–3 个工作日到账" : "，审核通过后预计 1–2 个工作日到账"}
              </p>
            )}
            <button
              type="button"
              disabled={busy || !(amount > 0) || !selectedAccount}
              onClick={() => setConfirmOpen(true)}
              className={btnCls + " w-full sm:w-auto"}
              data-testid="withdraw-submit"
            >
              提交提现申请
            </button>
          </div>
        )}
      </section>

      <section className={cardCls} data-testid="payout-accounts">
        <h3 className="text-base font-bold text-[var(--color-duo-eel)]">收款账号</h3>
        {accounts.length > 0 && (
          <ul className="mt-2 space-y-2">
            {accounts.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center gap-2 rounded-2xl bg-[var(--color-duo-polar)] px-3 py-2.5 text-sm text-[var(--color-duo-eel)]">
                <span className="font-medium">
                  {CHANNEL_LABEL[a.channel] ?? a.channel} · {a.holderName} · {a.maskedAccount}
                  {a.bankName ? `（${a.bankName}）` : ""}
                </span>
                {a.isDefault && (
                  <span className="rounded-full bg-[var(--color-duo-green)] px-2 py-0.5 text-[11px] font-bold text-neutral-900">默认</span>
                )}
                {!a.isDefault && (
                  <button type="button" onClick={() => void setDefault(a.id)} className="min-h-[44px] rounded-full px-2 text-xs text-[var(--color-duo-blue-ink)] underline">
                    设为默认
                  </button>
                )}
                <button type="button" onClick={() => void removeAccount(a.id)} className="min-h-[44px] rounded-full px-2 text-xs text-red-600 underline" aria-label={`删除账号 ${a.maskedAccount}`}>
                  删除
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="mt-3 grid gap-2 sm:grid-cols-2" data-testid="bind-account-form">
          <label className="block text-xs font-medium text-[var(--color-duo-wolf)]">
            渠道
            <select aria-label="收款渠道" value={bindChannel} onChange={(e) => setBindChannel(e.target.value)} className={inputCls + " mt-1"}>
              <option value="ALIPAY">支付宝</option>
              <option value="WECHAT">微信支付</option>
              <option value="BANK">银行卡</option>
            </select>
          </label>
          <label className="block text-xs font-medium text-[var(--color-duo-wolf)]">
            收款人姓名
            <input aria-label="收款人姓名" value={bindHolder} onChange={(e) => setBindHolder(e.target.value)} className={inputCls + " mt-1"} placeholder="与账号实名一致" />
          </label>
          <label className="block text-xs font-medium text-[var(--color-duo-wolf)]">
            收款账号
            <input aria-label="收款账号" value={bindAccount} onChange={(e) => setBindAccount(e.target.value)} className={inputCls + " mt-1"} placeholder="支付宝账号 / 微信号 / 卡号" />
          </label>
          {bindChannel === "BANK" && (
            <label className="block text-xs font-medium text-[var(--color-duo-wolf)]">
              开户行
              <input aria-label="开户行" value={bindBank} onChange={(e) => setBindBank(e.target.value)} className={inputCls + " mt-1"} placeholder="如 招商银行" />
            </label>
          )}
        </div>
        <button
          type="button"
          disabled={busy || !bindHolder.trim() || !bindAccount.trim() || (bindChannel === "BANK" && !bindBank.trim())}
          onClick={() => void submitBind()}
          className={btnCls + " mt-3"}
          data-testid="bind-account-submit"
        >
          绑定收款账号
        </button>
        <p className="mt-1.5 text-[11px] text-[var(--color-duo-hare)]">完整账号仅保存在服务端，页面只展示尾号。</p>
      </section>

      <section className={cardCls} data-testid="wallet-flows">
        <h3 className="text-base font-bold text-[var(--color-duo-eel)]">收支与提现历史</h3>
        <ul className="mt-2 space-y-1.5 text-sm leading-6 text-[var(--color-duo-wolf)]">
          {(overview?.flows ?? []).map((f) => (
            <li key={f.id} className="flex flex-wrap items-baseline justify-between gap-2 border-b border-[var(--color-duo-polar)] pb-1.5">
              <span>
                <b className={f.amount >= 0 ? "text-[var(--color-duo-green-ink)]" : "text-red-600"}>
                  {f.amount >= 0 ? "+" : ""}{formatYuan(f.amount)}
                </b>{" "}
                {f.contractTitle ? `· ${f.contractTitle}` : ""} {f.description ?? f.type}
              </span>
              <span className="text-[11px] text-[var(--color-duo-hare)]">{f.created_at.slice(0, 16).replace("T", " ")}</span>
            </li>
          ))}
          {(overview?.withdrawals ?? []).map((w) => (
            <li key={w.id} className="border-b border-[var(--color-duo-polar)] pb-2" data-testid="withdrawal-row">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <span>
                  提现 {formatYuan(w.amount)} · {CHANNEL_LABEL[w.channel] ?? w.channel} {w.account} ·
                  <span className={w.status === "approved" ? "font-bold text-[var(--color-duo-green-ink)]" : w.status === "rejected" ? "font-bold text-red-600" : "font-bold text-amber-700"}>
                    {w.status === "approved" ? "已打款" : w.status === "rejected" ? "已驳回" : "审核中"}
                  </span>
                </span>
                <span className="text-[11px] text-[var(--color-duo-hare)]">申请 {w.created_at.slice(0, 16).replace("T", " ")}</span>
              </div>
              {/* 模块7 提现时间线：申请 → 审核 → 打款流水号/驳回理由（精确到分） */}
              <p className="mt-0.5 text-[11px] leading-4 text-[var(--color-duo-wolf)]">
                {w.status === "approved" && (
                  <>
                    已于 {w.decidedAt ? w.decidedAt.slice(0, 16).replace("T", " ") : "—"} 打款
                    {w.payoutRef ? <> · 流水号 <b className="text-[var(--color-duo-eel)]">{w.payoutRef}</b></> : ""}
                    {w.payoutRemark ? <> · {w.payoutRemark}</> : ""}
                  </>
                )}
                {w.status === "rejected" && (
                  <>
                    已于 {w.decidedAt ? w.decidedAt.slice(0, 16).replace("T", " ") : "—"} 驳回
                    {w.rejectReason ? <>：<span className="font-bold text-red-600">{w.rejectReason}</span></> : ""}
                    {" · 冻结金额已退回余额"}
                  </>
                )}
                {w.status === "pending" && <>等待管理员审核打款中</>}
              </p>
            </li>
          ))}
          {overview && overview.flows.length === 0 && overview.withdrawals.length === 0 && (
            <li><DuoEmpty icon={Inbox} desc="暂无收支记录，完成一单后这里会显示明细" action="去大厅接单" onAction={() => { window.location.href = "/?view=provider"; }} testId="wallet-flows-empty" launchTestId="wallet-flows-empty-action" /></li>
          )}
        </ul>
      </section>
        </>
      )}

      {/* 模块4 买家账单：平台暂存支出 / 平台保障暂存 / 退款到账 + 诚意金逐笔（下单人视角，模块7 独立视图） */}
      {walletTab === "spend" && (
      <section className={cardCls} data-testid="buyer-bill">
        <h3 className="text-base font-bold text-[var(--color-duo-eel)]">消费与退款账单（下单人视角）</h3>
        <div className="mt-2 grid gap-2 sm:grid-cols-3">
          <div className="rounded-2xl bg-[var(--color-duo-polar)] px-3 py-2.5">
            <p className="text-[11px] text-[var(--color-duo-wolf)]">累计平台暂存支出</p>
            <p className="mt-0.5 text-lg font-bold text-[var(--color-duo-eel)]" data-testid="buyer-paid-total">
              ¥{overview?.buyer ? overview.buyer.escrowPaidTotal.toFixed(2) : "—"}
            </p>
          </div>
          <div className="rounded-2xl bg-[var(--color-duo-polar)] px-3 py-2.5">
            <p className="text-[11px] text-[var(--color-duo-wolf)]">当前平台保障暂存中</p>
            <p className="mt-0.5 text-lg font-bold text-[var(--color-duo-eel)]" data-testid="buyer-locked">
              ¥{overview?.buyer ? overview.buyer.escrowLockedAmount.toFixed(2) : "—"}
            </p>
          </div>
          <div className="rounded-2xl bg-[var(--color-duo-polar)] px-3 py-2.5">
            <p className="text-[11px] text-[var(--color-duo-wolf)]">累计已收到退款</p>
            <p className="mt-0.5 text-lg font-bold text-[var(--color-duo-green-ink)]" data-testid="buyer-refunded">
              ¥{overview?.buyer ? overview.buyer.refundedTotal.toFixed(2) : "—"}
            </p>
          </div>
        </div>
        <ul className="mt-3 space-y-1.5 text-sm leading-6 text-[var(--color-duo-wolf)]" data-testid="buyer-flows">
          {(overview?.buyer?.flows ?? []).map((f) => (
            <li key={f.id} className="flex flex-wrap items-baseline justify-between gap-2 border-b border-[var(--color-duo-polar)] pb-1.5">
              <span>
                <b className={f.signedAmount >= 0 ? "text-[var(--color-duo-green-ink)]" : "text-red-600"}>
                  {f.signedAmount >= 0 ? "+" : ""}{formatYuan(f.signedAmount)}
                </b>{" "}
                {f.label}
                {f.title ? ` · ${f.title}` : ""}
                {f.channel ? ` · ${CHANNEL_LABEL[f.channel.toUpperCase()] ?? f.channel}` : ""}
                {f.ref ? ` · 流水 ${f.ref}` : ""}
              </span>
              <span className="text-[11px] text-[var(--color-duo-hare)]">{f.created_at.slice(0, 16).replace("T", " ")}</span>
            </li>
          ))}
          {overview && (overview.buyer?.flows.length ?? 0) === 0 && (
            <li><DuoEmpty icon={Inbox} desc="暂无消费记录，付款到平台暂存后这里会逐笔显示" action="去发布需求" onAction={() => { window.location.href = "/"; }} testId="wallet-buyer-empty" launchTestId="wallet-buyer-empty-action" /></li>
          )}
        </ul>
      </section>
      )}

      <ConfirmDialog
        open={confirmOpen}
        title="确认提交提现？"
        body={`提现 ¥${amount > 0 ? amount.toFixed(2) : "0"} 到 ${selectedAccount ? `${CHANNEL_LABEL[selectedAccount.channel] ?? selectedAccount.channel} ${selectedAccount.maskedAccount}` : ""}${fee ? `，手续费 ${formatYuan(fee.fee)}，预计到账 ${formatYuan(fee.net)}` : ""}。提交后冻结对应余额，等待管理员审核打款。`}
        confirmLabel="确认提现"
        cancelLabel="再想想"
        onConfirm={() => void submitWithdraw()}
        onCancel={() => setConfirmOpen(false)}
      />
    </div>
  );
}
