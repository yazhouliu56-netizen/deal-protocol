"use client";

/**
 * 白纸黑字委托审批卡（第 1 切片）：品类/时间/区域/家庭偏好/参考价/安全边界一屏确认，
 * 缺项时就地给快速补充微按钮；动态部分（草稿、引导、价格）全部来自服务端 action 负载，
 * 本组件只负责渲染与回调上抛，不直接发单（发单链路在 ConciergeChatStream）。
 */
import { ShieldCheck } from "lucide-react";
import type { GuidedField, TalkDraft } from "@/base/order/publish-draft";
import { maskPublicArea } from "@/lib/demand/public-area";
import type { DemandActionPayload } from "@/lib/concierge/types";

const TRANSITION = "all 300ms cubic-bezier(0.16, 1, 0.3, 1)" as const;

export interface DemandApprovalCardProps {
  demand: DemandActionPayload;
  householdPreferenceLines: string[];
  busy: boolean;
  depositPending: boolean;
  feedback?: string;
  onGuidedChoice: (field: GuidedField, option: string) => void;
  onPreset: (text: string, patch: Partial<TalkDraft>) => void;
  onAdjust: () => void;
  onApprove: () => void;
  onConfirmDeposit: () => void;
  onCancelDeposit: () => void;
}

export default function DemandApprovalCard({
  demand,
  householdPreferenceLines,
  busy,
  depositPending,
  feedback,
  onGuidedChoice,
  onPreset,
  onAdjust,
  onApprove,
  onConfirmDeposit,
  onCancelDeposit,
}: DemandApprovalCardProps) {
  return (
                    <div
                      data-testid="concierge-approval-card"
                      className="w-full max-w-[560px] rounded-3xl border-2 border-[var(--color-duo-green)] bg-white p-3 shadow-sm sm:ml-11"
                    >
                      <p className="flex items-center gap-1.5 text-base font-black text-[var(--color-duo-eel)]">
                        <ShieldCheck className="size-5 text-[var(--color-duo-green-dark)]" aria-hidden="true" />
                        白纸黑字委托卡
                      </p>
                      <dl className="mt-2 space-y-1.5 text-sm">
                        <div className="flex gap-2">
                          <dt className="w-20 shrink-0 font-bold text-[var(--color-duo-wolf)]">服务品类</dt>
                          <dd className="min-w-0 flex-1 font-bold text-[var(--color-duo-eel)]">{demand.draft.category || "待确认"}</dd>
                        </div>
                        <div className="flex gap-2">
                          <dt className="w-20 shrink-0 font-bold text-[var(--color-duo-wolf)]">预约时间</dt>
                          <dd className="min-w-0 flex-1 text-[var(--color-duo-eel)]">{demand.draft.time || "待补充"}</dd>
                        </div>
                        <div className="flex gap-2">
                          <dt className="w-20 shrink-0 font-bold text-[var(--color-duo-wolf)]">所在区域</dt>
                          <dd className="min-w-0 flex-1 text-[var(--color-duo-eel)]">
                            {demand.draft.onlineOnly || demand.draft.deliveryMode === "online"
                              ? "纯线上远程交付"
                              : demand.draft.area
                                ? maskPublicArea(demand.draft.area)
                                : "待补充"}
                          </dd>
                        </div>
                        <div className="flex gap-2">
                          <dt className="w-20 shrink-0 font-bold text-[var(--color-duo-wolf)]">家庭偏好</dt>
                          <dd className="min-w-0 flex-1 text-[var(--color-duo-eel)]">
                            {householdPreferenceLines.length > 0 ? householdPreferenceLines.join("；") : "暂无已保存的家庭偏好"}
                          </dd>
                        </div>
                        <div className="flex gap-2">
                          <dt className="w-20 shrink-0 font-bold text-[var(--color-duo-wolf)]">参考价格</dt>
                          <dd className="min-w-0 flex-1 text-[var(--color-duo-eel)]">
                            {demand.priceSuggestion
                              ? `¥${demand.priceSuggestion.minYuan} ~ ¥${demand.priceSuggestion.maxYuan}（建议 ¥${demand.priceSuggestion.recommendedYuan}）`
                              : "确认条件后我再帮您测算参考价"}
                            {demand.priceSuggestion?.tierLabel && (
                              <span className="ml-1.5 inline-flex items-center rounded-full bg-[var(--color-duo-blue-mist)] px-2 py-0.5 text-[10px] font-bold text-[var(--color-duo-blue-ink)]">
                                {demand.priceSuggestion.tierLabel}
                              </span>
                            )}
                          </dd>
                        </div>
                        <div className="flex gap-2">
                          <dt className="w-20 shrink-0 font-bold text-[var(--color-duo-wolf)]">安全边界</dt>
                          <dd className="min-w-0 flex-1 text-[var(--color-duo-eel)]">
                            {(demand.smartPromises ?? []).slice(0, 2).join("；") || "费用经平台托管，验收通过再放款，具体以合同约定为准。"}
                          </dd>
                        </div>
                      </dl>

                      {(demand.guidedFields ?? []).some((g) => !g.value && g.options.length > 0) && (
                        <div className="mt-3 space-y-2" data-testid="concierge-guided-chips">
                          {(demand.guidedFields ?? [])
                            .filter((g) => !g.value && g.options.length > 0)
                            .slice(0, 3)
                            .map((field) => (
                              <div key={field.key}>
                                <p className="text-xs font-bold text-[var(--color-duo-wolf)]">{field.question}</p>
                                <div className="mt-1 flex flex-wrap gap-1.5">
                                  {field.options.slice(0, 4).map((option) => (
                                    <button
                                      key={option}
                                      type="button"
                                      data-testid="concierge-guided-chip"
                                      onClick={() => onGuidedChoice(field, option)}
                                      className="min-h-[36px] rounded-full border border-[var(--color-duo-swan)] bg-[var(--color-duo-polar)] px-3 text-sm font-bold text-[var(--color-duo-eel)] hover:bg-[var(--color-duo-green-light)]"
                                      style={{ transition: TRANSITION }}
                                    >
                                      {option}
                                    </button>
                                  ))}
                                </div>
                              </div>
                            ))}
                        </div>
                      )}

                      {demand.missing.includes("budget") && (
                        <div className="mt-2 flex flex-wrap gap-1.5" data-testid="concierge-budget-chips">
                          {[150, 250, 400].map((amount) => (
                            <button
                              key={amount}
                              type="button"
                              onClick={() => onPreset(`预算约${amount}元`, { budgetYuan: amount })}
                              className="min-h-[36px] rounded-full border border-[var(--color-duo-swan)] bg-[var(--color-duo-polar)] px-3 text-sm font-bold text-[var(--color-duo-eel)] hover:bg-[var(--color-duo-green-light)]"
                              style={{ transition: TRANSITION }}
                            >
                              预算约 ¥{amount}
                            </button>
                          ))}
                        </div>
                      )}
                      {demand.missing.includes("time") && (
                        <div className="mt-2 flex flex-wrap gap-1.5" data-testid="concierge-time-chips">
                          {["今天下午", "明天下午", "周末上午"].map((slot) => (
                            <button
                              key={slot}
                              type="button"
                              onClick={() => onPreset(`时间定在${slot}`, { time: slot })}
                              className="min-h-[36px] rounded-full border border-[var(--color-duo-swan)] bg-[var(--color-duo-polar)] px-3 text-sm font-bold text-[var(--color-duo-eel)] hover:bg-[var(--color-duo-green-light)]"
                              style={{ transition: TRANSITION }}
                            >
                              {slot}
                            </button>
                          ))}
                        </div>
                      )}

                      {depositPending ? (
                        <div className="mt-3 rounded-2xl bg-[var(--color-duo-polar)] p-3" data-testid="concierge-deposit-confirm">
                          <p className="text-sm text-[var(--color-duo-eel)]">本次发布需要先缴纳一笔诚意金，确认后我立即发起委托。</p>
                          <div className="mt-2 flex flex-wrap gap-2">
                            <button
                              type="button"
                              data-testid="concierge-deposit-confirm-btn"
                              disabled={busy}
                              onClick={() => onConfirmDeposit()}
                              className="min-h-[44px] rounded-2xl bg-[var(--color-duo-green)] px-4 text-sm font-bold text-[var(--color-duo-eel)] disabled:opacity-50"
                              style={{ transition: TRANSITION }}
                            >
                              确认缴纳并发起
                            </button>
                            <button
                              type="button"
                              onClick={onCancelDeposit}
                              className="min-h-[44px] rounded-2xl border border-[var(--color-duo-swan)] bg-white px-4 text-sm font-bold text-[var(--color-duo-wolf)]"
                              style={{ transition: TRANSITION }}
                            >
                              先不发了
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="mt-3 flex flex-wrap gap-2">
                          <button
                            type="button"
                            data-testid="concierge-adjust-btn"
                            onClick={onAdjust}
                            className="min-h-[44px] flex-1 rounded-2xl border border-[var(--color-duo-swan)] bg-white px-4 text-sm font-bold text-[var(--color-duo-eel)] hover:bg-[var(--color-duo-polar)]"
                            style={{ transition: TRANSITION }}
                          >
                            换个条件微调
                          </button>
                          <button
                            type="button"
                            data-testid="concierge-approve-btn"
                            disabled={busy || !demand.draft.category}
                            onClick={() => onApprove()}
                            className="min-h-[44px] flex-1 rounded-2xl bg-[var(--color-duo-green)] px-4 text-sm font-black text-[var(--color-duo-eel)] disabled:opacity-40"
                            style={{ transition: TRANSITION }}
                          >
                            {busy ? "正在发起" : "同意并托管发起"}
                          </button>
                        </div>
                      )}
                      {!demand.draft.category && (
                        <p className="mt-1 text-xs text-[var(--color-duo-orange-ink)]">先补一句想办的事或服务品类，我再帮您发起。</p>
                      )}
                      {feedback && <p className="mt-2 text-sm text-[var(--color-duo-wolf)]">{feedback}</p>}
                    </div>

  );
}
