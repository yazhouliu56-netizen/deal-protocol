"use client";

import { DEMAND_STATUS_LABELS, FUND_STATUS_LABELS, formatDiffValue, diffStageRows, UNKNOWN_STATUS_LABEL, payActionLabel } from "./status-labels";
import { Mic, Phone, PhoneOff, ShieldCheck, Sparkles, TriangleAlert, Users } from "lucide-react";
import LiveCallDock from "./LiveCallDock";
import { ContractBriefingPanel, ContractEscrowReceipt, ContractWarrantyPanel } from "./ContractSettledPanels";
import { renderMarkdownSafe, inputCls, primaryBtn, ghostBtn } from "./contract-workspace-shared";
import { useContractBag } from "./contract-workspace-shared";

export default function ContractProtocolPanel() {
  const { contract, demandStatus, demandTitle, familySharePath, setFamilySharePath, names, escrowReceipt, busy, showNegotiate, setShowNegotiate, showFullDoc, setShowFullDoc, negAmount, setNegAmount, negStartsAt, setNegStartsAt, negNotes, setNegNotes, negReason, setNegReason, polishBusy, polishMsg, negStages, setNegStages, negErr, liveNegLine, contractId, user, voice, liveNeg, liveNegActive, liveNegConnected, toggleNegVoice, terms, isCustomer, isProvider, isParty, isMockPay, payConfigMissing, amountLabel, refundGroups, openNegotiate, submitNegotiate, polishNotes, doConfirm, askPay, askReject, askCancel, askWithdraw, fund, warrantyDays, warrantyExpiresAt, neg, diffs, sourceMode } = useContractBag();
  return (
    <>
      <div className="space-y-6" data-testid="contract-tab-panel-protocol">
      {diffs.length > 0 && (
        <section className="rounded-2xl border-2 border-red-300 bg-red-50 p-5">
          <h2 className="flex items-center gap-1.5 font-bold text-red-900"><TriangleAlert className="size-5" aria-hidden="true" />修改约定变更对比（限 1 次机会）</h2>
          <p className="mt-1 text-sm text-red-800">
            发起方：{contract.modified_by ? (names[contract.modified_by] ?? "对方") : "—"}
            {contract.modify_reason ? ` · 理由：${contract.modify_reason}` : ""}
          </p>
          <ul className="mt-3 space-y-2">
            {diffs.map((d, i) =>
              d.field === "stages" ? (
                <li key={i} className="rounded-lg bg-white px-3 py-2 text-base" data-testid="diff-stages">
                  <span className="font-medium text-[var(--color-duo-eel)]">{d.label}：</span>
                  <span className="mt-1 block space-y-1">
                    {diffStageRows(d.before, d.after).map((r) => {
                      const fmt = (s?: { title: string; weightPct?: number; amountYuan?: number }) =>
                        s ? `${s.title || "未命名"}${s.weightPct != null ? ` · ${s.weightPct}%` : ""}${s.amountYuan != null ? ` · ¥${s.amountYuan}` : ""}` : "";
                      return (
                        <span key={r.index} className="flex flex-wrap items-center gap-1.5 text-sm">
                          <span className="font-bold text-[var(--color-duo-wolf)]">第{r.index + 1}期：</span>
                          {r.status === "added" && <span className="rounded bg-[var(--color-duo-blue-mist)] px-2 py-0.5 font-bold text-[var(--color-duo-green-ink)]">新增「{fmt(r.after)}」</span>}
                          {r.status === "removed" && <span className="rounded bg-red-100 px-2 py-0.5 text-red-800 line-through">删除「{fmt(r.before)}」</span>}
                          {r.status === "changed" && (
                            <>
                              <span className="rounded bg-red-100 px-2 py-0.5 text-red-800 line-through">{fmt(r.before)}</span>
                              <span aria-hidden>→</span>
                              <span className="rounded bg-[var(--color-duo-blue-mist)] px-2 py-0.5 font-bold text-[var(--color-duo-green-ink)]">{fmt(r.after)}</span>
                            </>
                          )}
                          {r.status === "same" && <span className="text-[var(--color-duo-hare)]">「{fmt(r.after)}」未变</span>}
                        </span>
                      );
                    })}
                  </span>
                  <span className="ml-1 rounded-full bg-[var(--color-duo-eel)] px-2 py-0.5 align-middle text-[11px] font-bold text-white">[已修改]</span>
                </li>
              ) : (
                <li key={i} className="flex flex-wrap items-center gap-2 rounded-lg bg-white px-3 py-2 text-base">
                  <span className="font-medium text-[var(--color-duo-eel)]">{d.label}：</span>
                  <span className="rounded bg-red-100 px-2 py-0.5 text-red-800 line-through">{formatDiffValue(d.before)}</span>
                  <span aria-hidden>→</span>
                  <span className="rounded bg-[var(--color-duo-blue-mist)] px-2 py-0.5 font-bold text-[var(--color-duo-green-ink)]">{formatDiffValue(d.after)}</span>
                  <span className="rounded-full bg-[var(--color-duo-eel)] px-2 py-0.5 text-[11px] font-bold text-white">[已修改]</span>
                </li>
              ),
            )}
          </ul>
        </section>
      )}

      {/* 6 批 80/20：人话契约执行卡片为主视觉（占 80%），完整法律全文折叠收纳于底部 */}
      <section className="grid gap-4 lg:grid-cols-2">
        <div className="duo-card p-5">
          <h2 className="font-bold text-[var(--color-duo-eel)]">① 交付清单与核心要求</h2>
          <p className="mt-1 text-sm font-medium text-[var(--color-duo-wolf)]">
            {terms.title || demandTitle || "本订单服务"}
          </p>
          <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm leading-6 text-[var(--color-duo-wolf)]">
            {(terms.stages ?? []).map((s, i) => (
              <li key={i}>
                <span className="font-medium text-[var(--color-duo-eel)]">{s.title}</span>：{s.acceptance}
              </li>
            ))}
            {(terms.stages ?? []).length === 0 && <li>按订单整体交付并验收</li>}
          </ol>
          <p className="mt-2 text-sm text-[var(--color-duo-wolf)]">
            <span className="font-medium text-[var(--color-duo-eel)]">服务证据：</span>
            {(terms.evidence ?? []).map((e) => `${e.label}${e.required ? "（必填）" : ""}`).join("、") || "完工照片"}
          </p>
          {terms.customNotes && (
            <p className="mt-2 rounded-2xl bg-[var(--color-duo-blue-mist)] px-3 py-2 text-sm leading-6 text-[var(--color-duo-blue-ink)]">
              特别约定：{terms.customNotes}
            </p>
          )}
        </div>

        <div className="duo-card p-5">
          <h2 className="font-bold text-[var(--color-duo-eel)]">② 时间与地点约定</h2>
          <div className="mt-2 space-y-1 text-sm leading-6 text-[var(--color-duo-wolf)]">
            <p>
              <span className="font-medium text-[var(--color-duo-eel)]">约定开始：</span>
              {terms.startsAt ? new Date(terms.startsAt).toLocaleString() : "待双方约定（以订单时间口径为准）"}
            </p>
            <p>
              <span className="font-medium text-[var(--color-duo-eel)]">服务地点：</span>
              {terms.area || "按订单约定地点服务（见需求详情）"}
            </p>
            <p>
              <span className="font-medium text-[var(--color-duo-eel)]">服务进度：</span>
              {DEMAND_STATUS_LABELS[demandStatus ?? ""] ?? UNKNOWN_STATUS_LABEL}
            </p>
          </div>
          <h3 className="mt-4 text-sm font-bold text-[var(--color-duo-eel)]">③ 总金额与分期里程碑</h3>
          <p className="mt-1 text-sm text-[var(--color-duo-wolf)]">
            总金额 <span className="text-base font-bold text-[var(--color-duo-eel)]">¥{amountLabel}</span>
            {" · 平台保障状态："}
            {FUND_STATUS_LABELS[fund ?? ""] ?? UNKNOWN_STATUS_LABEL}
            {" · 全款由平台保障，验收后逐期放款"}
          </p>
          <ol className="mt-1 list-decimal space-y-1 pl-5 text-sm leading-6 text-[var(--color-duo-wolf)]">
            {(terms.stages ?? []).map((s, i) => (
              <li key={i}>
                {s.title}（{s.weightPct}%）：¥{s.amountYuan ?? "—"}
                <span className="text-[var(--color-duo-hare)]"> · 凭证：{s.acceptance}</span>
              </li>
            ))}
            {(terms.stages ?? []).length === 0 && <li>整单验收后一次性放款</li>}
          </ol>
        </div>

        <div className="duo-card p-5 lg:col-span-2">
          <h2 className="font-bold text-[var(--color-duo-eel)]">④ 行业保障与违约赔付摘要</h2>
          {refundGroups.customerFault.length > 0 && (
            <div className="mt-2">
              <h3 className="text-sm font-semibold text-[var(--color-duo-eel)]">若下单人取消/违约</h3>
              <ul className="mt-1 list-disc space-y-1 pl-5 text-sm leading-6 text-[var(--color-duo-wolf)]">
                {refundGroups.customerFault.map((it, i) => (
                  <li key={i}>
                    {it.stageLabel}
                    {it.withinHours ? `（开始前 ${it.withinHours} 小时内）` : ""}：{it.outcomeText}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {refundGroups.providerFault.length > 0 && (
            <div className="mt-2">
              <h3 className="text-sm font-semibold text-[var(--color-duo-eel)]">若服务方爽约/违约</h3>
              <ul className="mt-1 list-disc space-y-1 pl-5 text-sm leading-6 text-[var(--color-duo-wolf)]">
                {refundGroups.providerFault.map((it, i) => (
                  <li key={i}>
                    {it.stageLabel}
                    {it.withinHours ? `（开始前 ${it.withinHours} 小时内）` : ""}：{it.outcomeText}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {refundGroups.customerFault.length === 0 && refundGroups.providerFault.length === 0 && (
            <p className="mt-1 text-sm text-[var(--color-duo-wolf)]">按平台标准规则退款（未服务全额退回）</p>
          )}
          <p className="mt-2 text-xs leading-5 text-[var(--color-duo-wolf)]">
            平台抽佣 {Math.round((terms.commission?.platform ?? 0) * 100)}% · 退款由合同规则核计算（仲裁裁决额除外）· 争议处理以本协议与证据为准
            {terms.arbitrationAgreement ? " · 双方已同意仲裁条款" : ""}
          </p>
        </div>

        {/* 20% 折叠全文：完整法律文本默认收起（先转义后渲染，沿用既有安全渲染） */}
        <div className="duo-card p-5 lg:col-span-2">
          <button
            type="button"
            onClick={() => setShowFullDoc((v) => !v)}
            aria-expanded={showFullDoc}
            className="inline-flex min-h-[44px] items-center rounded-full border border-[var(--color-duo-swan)] bg-white px-4 py-1.5 text-sm font-medium text-[var(--color-duo-blue-ink)] shadow-sm hover:bg-[var(--color-duo-blue-mist)]"
          >
            {showFullDoc ? "收起完整法律约束全文 ▴" : "查看完整法律约束全文 ▾"}
          </button>
          {showFullDoc && (
            <div
              className="duo-rise prose-sm mt-3 max-w-none text-sm leading-6 text-[var(--color-duo-eel)] [&_h1]:text-base [&_h1]:font-bold [&_h2]:mt-4 [&_h2]:font-bold [&_h3]:mt-3 [&_h3]:font-semibold [&_li]:my-0.5 [&_p]:my-1 [&_ul]:my-1"
              dangerouslySetInnerHTML={{ __html: renderMarkdownSafe(contract.contract_doc_markdown ?? "（暂无正文）") }}
            />
          )}
        </div>
      </section>

      {isParty && fund === "PENDING_HELD" && neg === "DRAFT" && (
        <section className="rounded-2xl border border-[var(--color-duo-swan)] bg-white p-5 shadow-sm">
          <h2 className="font-bold text-[var(--color-duo-eel)]">修改约定（限 1 次）</h2>
          <p className="mt-1 text-sm text-[var(--color-duo-wolf)]">
            {isProvider
              ? "接单要点已生成：先核对下方约定，确认无误可点「确认接单要点」；想改条件就发起一次修改约定，等下单人确认。"
              : "确认无误可直接付款到平台暂存；想调整条件可先发起一次修改约定，等服务方确认。"}
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button onClick={openNegotiate} className={ghostBtn}>发起修改约定（限 1 次）</button>
            {isProvider && (
              <button onClick={() => void doConfirm("confirm")} disabled={busy === "confirm"} className={primaryBtn}>
                {busy === "confirm" ? "确认中…" : "确认接单要点"}
              </button>
            )}
            {isProvider && (demandStatus === "ASSIGNED" || demandStatus === "BOOKED") && (
              <button
                onClick={askWithdraw}
                data-testid="provider-withdraw-btn"
                className="inline-flex min-h-[44px] items-center rounded-full border border-red-300 bg-white px-4 py-1.5 text-sm font-medium text-red-700 hover:bg-red-50"
              >
                撤回接单
              </button>
            )}
            {isCustomer && (
              <button
                type="button"
                data-testid="family-review-share-btn"
                className="inline-flex min-h-[44px] items-center rounded-full border border-[var(--color-duo-blue)] bg-white px-4 py-1.5 text-sm font-bold text-[var(--color-duo-blue-ink)] hover:bg-[var(--color-duo-blue-mist)]"
                onClick={() => {
                  void fetch(`/api/contracts/${contractId}/family-review`, { method: "POST" })
                    .then((r) => (r.ok ? r.json() : null))
                    .then((j: { path?: string } | null) => {
                      if (j?.path) setFamilySharePath(j.path);
                    })
                    .catch(() => {});
                }}
              >
                <Users className="mr-1 inline size-4" aria-hidden="true" />生成子女把关链接
              </button>
            )}
            {familySharePath && (
              <span className="w-full rounded-2xl bg-[var(--color-duo-blue-mist)] px-3 py-2 text-sm text-[var(--color-duo-blue-ink)]" data-testid="family-review-link-shown">
                子女把关链接（复制发给家人，7 天有效、结案作废）：{familySharePath}
              </span>
            )}
            {isCustomer && (
              <button onClick={askPay} disabled={busy === "pay"} className={primaryBtn}>
                {busy === "pay" ? "平台暂存中…" : `同意协议并${payActionLabel(isMockPay, amountLabel)}`}
              </button>
            )}
            {isCustomer && (
              <button onClick={askCancel} disabled={busy === "cancel-demand"} className="inline-flex min-h-[44px] items-center rounded-full border border-red-300 bg-white px-4 py-1.5 text-sm font-medium text-red-700 hover:bg-red-50 disabled:opacity-50">
                取消需求/订单
              </button>
            )}
          </div>
          {showNegotiate && (
            <div className="mt-4 space-y-3 rounded-2xl bg-[var(--color-duo-polar)] p-4">
              <div className="grid gap-3 sm:grid-cols-3">
                <div>
                  <label className="block text-sm font-medium text-[var(--color-duo-wolf)]">协议金额（元）</label>
                  <input type="number" min="1" className={inputCls} value={negAmount} onChange={(e) => setNegAmount(e.target.value)} />
                </div>
                <div>
                  <label className="block text-sm font-medium text-[var(--color-duo-wolf)]">约定开始时间</label>
                  <input type="datetime-local" className={inputCls} value={negStartsAt} onChange={(e) => setNegStartsAt(e.target.value)} />
                </div>
                <div>
                  <label className="block text-sm font-medium text-[var(--color-duo-wolf)]">修改原因</label>
                  <input className={inputCls} placeholder="例如：议价让步" value={negReason} onChange={(e) => setNegReason(e.target.value)} />
                </div>
              </div>
              <div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="block text-sm font-medium text-[var(--color-duo-wolf)]">补充特别约定</label>
                  <span className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      onClick={() =>
                        liveNegActive
                          ? liveNeg.disconnect()
                          : void liveNeg.connect().catch(() => {})
                      }
                      aria-pressed={liveNegActive}
                      className={`inline-flex min-h-[44px] items-center rounded-full px-3 py-1 text-xs font-medium shadow-sm transition ${
                        liveNegActive
                          ? "bg-red-600 text-white hover:bg-red-700"
                          : "bg-[var(--color-duo-green)] text-neutral-900 hover:brightness-105"
                      }`}
                    >
                      {liveNegActive ? (
                        <span className="inline-flex items-center gap-1"><PhoneOff className="size-3.5" aria-hidden="true" />挂断口述</span>
                      ) : (
                        <span className="inline-flex items-center gap-1"><Phone className="size-3.5" aria-hidden="true" />语音口述微调</span>
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={toggleNegVoice}
                      aria-pressed={voice.listening}
                      className={`inline-flex min-h-[44px] items-center rounded-full px-3 py-1 text-xs font-medium transition ${
                        voice.listening
                          ? "voice-listening bg-[var(--color-duo-green)] text-neutral-900"
                          : "border border-[var(--color-duo-swan)] bg-white text-[var(--color-duo-blue-ink)] hover:bg-[var(--color-duo-blue-mist)]"
                      }`}
                    >
                      <Mic className="mr-1 inline size-4" aria-hidden="true" />{voice.listening ? "正在听…" : "语音输入"}
                    </button>
                    <button
                      type="button"
                      onClick={() => void polishNotes()}
                      disabled={polishBusy}
                      className="inline-flex min-h-[44px] items-center rounded-full border border-[var(--color-duo-blue)] px-3 py-1 text-xs font-medium text-[var(--color-duo-blue-ink)] hover:bg-[var(--color-duo-blue-mist)] disabled:opacity-50"
                    >
                      {polishBusy ? "AI 润色中…" : (<span className="inline-flex items-center gap-1"><Sparkles className="size-3.5" aria-hidden="true" />AI 一句话润色</span>)}
                    </button>
                  </span>
                </div>
                <input className={inputCls} placeholder="例如：自带工具，周六上午到场（也可语音转文字后点润色）" value={negNotes} onChange={(e) => setNegNotes(e.target.value)} />
                {polishMsg && <p className="mt-1 text-xs text-[var(--color-duo-blue-ink)]">{polishMsg}</p>}
                <LiveCallDock
                  state={liveNeg.state}
                  muted={liveNeg.muted}
                  liveConnected={liveNegConnected}
                  onToggleMute={() => liveNeg.setMuted(!liveNeg.muted)}
                  onInterrupt={() => liveNeg.interrupt()}
                  onHangup={() => liveNeg.disconnect()}
                  showCamera={false}
                  lastLine={liveNegLine}
                />
              </div>
              <div>
                <span className="block text-sm font-medium text-[var(--color-duo-wolf)]">分期验收计划</span>
                <div className="mt-2 space-y-2">
                  {negStages.map((s, i) => (
                    <div key={i} className="grid gap-2 sm:grid-cols-[1fr_90px_1fr_auto]">
                      <input className={inputCls} value={s.title} placeholder="阶段名" onChange={(e) => setNegStages((prev) => prev.map((x, xi) => (xi === i ? { ...x, title: e.target.value } : x)))} />
                      <input className={inputCls} type="number" min="1" max="99" value={s.weightPct} placeholder="权重%" onChange={(e) => setNegStages((prev) => prev.map((x, xi) => (xi === i ? { ...x, weightPct: Number(e.target.value) } : x)))} />
                      <input className={inputCls} value={s.acceptance} placeholder="验收标准" onChange={(e) => setNegStages((prev) => prev.map((x, xi) => (xi === i ? { ...x, acceptance: e.target.value } : x)))} />
                      <button
                        type="button"
                        aria-label={`删除第${i + 1}期`}
                        disabled={negStages.length <= 1}
                        onClick={() => setNegStages((prev) => prev.filter((_, xi) => xi !== i))}
                        className="inline-flex min-h-[44px] items-center rounded-lg border border-red-300 bg-white px-3 text-xs font-bold text-red-700 hover:bg-red-50 disabled:opacity-40"
                      >
                        删除本期
                      </button>
                    </div>
                  ))}
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      data-testid="neg-stage-add"
                      onClick={() => setNegStages((prev) => [...prev, { title: `新阶段${prev.length + 1}`, weightPct: 0, acceptance: "验收确认" }])}
                      className="inline-flex min-h-[44px] items-center rounded-full border border-[var(--color-duo-green)] bg-white px-3.5 text-xs font-bold text-[var(--color-duo-green-ink)] hover:bg-[var(--color-duo-green)]/10"
                    >
                      ＋ 新增阶段
                    </button>
                    <span className={`text-xs font-bold ${negStages.reduce((a, s) => a + (Number(s.weightPct) || 0), 0) === 100 ? "text-[var(--color-duo-green-ink)]" : "text-red-600"}`}>
                      权重合计 {negStages.reduce((a, s) => a + (Number(s.weightPct) || 0), 0)}%（须等于 100%）
                    </span>
                  </div>
                </div>
              </div>
              {negErr && (
                <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">
                  {negErr}
                </p>
              )}
              <div className="flex gap-2">
                <button onClick={() => void submitNegotiate()} disabled={busy === "negotiate"} className={primaryBtn}>
                  {busy === "negotiate" ? "提交中…" : "提交修改（机会仅 1 次）"}
                </button>
                <button onClick={() => setShowNegotiate(false)} className={ghostBtn}>取消</button>
              </div>
            </div>
          )}
        </section>
      )}

      {isParty && fund === "PENDING_HELD" && neg === "PENDING_COUNTERPARTY_CONFIRM" && (
        <section className="rounded-2xl border border-amber-300 bg-amber-50 p-5">
          <h2 className="font-bold text-amber-900">
            {sourceMode === "A2_QUOTE" ? "服务方报价待您确认" : "等待对方确认修改约定"}
          </h2>
          {contract.modified_by === user?.id ? (
            <p className="mt-2 text-sm text-amber-900">
              {sourceMode === "A2_QUOTE"
                ? "您的报价已提交，等待买家决定（同意即按报价锁定，拒绝则合同作废、需求退回大厅）。"
                : "这是您发起的修改，请等待对方决定。您不能自行确认自己的修改。"}
            </p>
          ) : sourceMode === "A2_QUOTE" ? (
            <>
              <p className="mt-1 text-sm leading-6 text-amber-900" data-testid="a2-quote-decision">
                服务方报价 <b>¥{Number(diffs.find((x) => x.field === "amountYuan")?.after ?? terms.amountYuan ?? 0)}</b>
                （原预算 ¥{Number(diffs.find((x) => x.field === "amountYuan")?.before ?? 0)}）
                {contract.modify_reason ? ` · 报价说明：${contract.modify_reason}` : ""}
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <button onClick={() => void doConfirm("confirm")} disabled={busy === "confirm"} className={primaryBtn} data-testid="a2-confirm-quote">
                  {busy === "confirm" ? "锁定中…" : `同意报价并去付款 ¥${Number(diffs.find((x) => x.field === "amountYuan")?.after ?? terms.amountYuan ?? 0)}`}
                </button>
                <button
                  onClick={askReject}
                  disabled={busy === "reject"}
                  className="inline-flex min-h-[44px] items-center rounded-full border border-red-300 bg-white px-4 py-1.5 text-sm font-medium text-red-700 hover:bg-red-50 disabled:opacity-50"
                  data-testid="a2-reject-quote"
                >
                  拒绝报价并释放需求
                </button>
              </div>
              <p className="mt-2 text-xs text-amber-800">同意后协议锁定，请继续完成全款付款到平台暂存；拒绝后合同作废、需求退回大厅重新匹配。</p>
            </>
          ) : (
            <>
              <p className="mt-1 text-sm text-amber-900">
                请先看上方红绿对比，然后三选一：接受修改并锁定、保持原约（按原条款锁定）、或拒绝并退回大厅重匹配。
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <button onClick={() => void doConfirm("confirm")} disabled={busy === "confirm"} className={primaryBtn}>
                  {busy === "confirm" ? "锁定中…" : "接受修改并锁定"}
                </button>
                <button onClick={() => void doConfirm("keep")} disabled={busy === "keep"} className={ghostBtn}>
                  {busy === "keep" ? "处理中…" : "保持原约（按原条款锁定）"}
                </button>
                <button onClick={askReject} disabled={busy === "reject"} className="inline-flex min-h-[44px] items-center rounded-full border border-red-300 bg-white px-4 py-1.5 text-sm font-medium text-red-700 hover:bg-red-50 disabled:opacity-50">
                  拒绝并退回大厅重匹配
                </button>
              </div>
            </>
          )}
        </section>
      )}

      {isParty && fund === "PENDING_HELD" && neg === "LOCKED" && isCustomer && (
        <section className="rounded-2xl border border-[var(--color-duo-swan)] bg-white p-5 shadow-sm">
          <h2 className="font-bold text-[var(--color-duo-eel)]">全款平台暂存</h2>
          <p className="mt-1 text-sm text-[var(--color-duo-wolf)]">
            协议已锁定。点击后按合同金额全款进入平台保障暂存，服务验收后逐期放款。
            {isMockPay && "（当前为本地测试通道，模拟付款到平台暂存不会真实扣款。）"}
            {payConfigMissing && "（正式支付通道尚未配置，请联系平台完成配置。）"}
          </p>
          <button onClick={askPay} disabled={busy === "pay"} className={`${primaryBtn} mt-3`}>
            {busy === "pay" ? "平台暂存中…" : payActionLabel(isMockPay, amountLabel)}
          </button>
        </section>
      )}

      {isParty && fund === "HELD" && escrowReceipt && <ContractEscrowReceipt receipt={escrowReceipt} />}

      {/* 批20：家庭会员双倍保障徽标（建约快照 +30 天，付款到平台暂存后至结算全程可见） */}
      {isParty && terms.householdMemberDoubleProtection === true && (
        <p className="rounded-2xl bg-[var(--color-duo-blue-mist)] px-4 py-3 text-sm font-bold leading-6 text-[var(--color-duo-blue-ink)]" data-testid="household-double-protection-badge">
          <ShieldCheck className="mr-1 inline size-4" aria-hidden="true" />家庭会员双倍意外与财产保障升级 · 质保期免费延长 +30 天
        </p>
      )}
          {/* 22B 质保返修面板归入「协议与补充项目质保」Tab（自结算区迁入，逻辑不变） */}
          {/* 批17B 质保窗：已结算且快照天数>0 时呈现徽标/返修面板（当事双方可见） */}
          {isParty && fund === "SETTLED" && warrantyDays > 0 && (
            <ContractWarrantyPanel
              contractId={contractId}
              isCustomer={isCustomer}
              isProvider={isProvider}
              warrantyDays={warrantyDays}
              expiresAtIso={warrantyExpiresAt}
            />
          )}
          {/* 第2-1B刀：已结算后回顾《今日安心简报》（只读展示，显隐由卡内数据决定） */}
          {isParty && fund === "SETTLED" && <ContractBriefingPanel contractId={contractId} />}
      </div>
    </>
  );
}
