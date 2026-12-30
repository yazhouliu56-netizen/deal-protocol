"use client";

/**
 * UI 第 2 刀抽离：对话舱「高级约定」抽屉内容（恶劣天气/拓扑/材料模式/留存开关/外部插槽）。
 * 状态仍由 AiDemandCabin 持有，本组件只收值+回调；data-testid 与文案逐字保留。
 */
import type { ReactNode } from "react";
import { CloudRain, Hammer, Settings, Users } from "lucide-react";
import CabinRetentionControls from "@/components/workspace/CabinRetentionControls";
import type { CabinRetentionControlsProps } from "@/components/workspace/CabinRetentionControls";
import type { PlatformFeatures } from "@/lib/platform/features";

export type CabinMaterialMode = "labor_only" | "all_inclusive" | "inspect_first";
export type CabinTopologyMode = "one_to_one" | "one_to_many" | "buddy_meetup";

interface CabinAdvancedControlsProps extends CabinRetentionControlsProps {
  advancedEffectiveOpen: boolean;
  advancedActive: boolean;
  onToggleAdvanced: () => void;
  severeWeather: boolean;
  onSevereWeatherChange: (v: boolean) => void;
  /** 全链路交付方式：纯线上时隐藏天气补贴（无需出行）；缺省按线下显示。 */
  deliveryMode?: "online" | "onsite" | "buddy";
  /** AI 动态贴心约定建议（可点标签，点选合入交付约定）。 */
  smartPromises?: string[];
  selectedSmartPromises?: string[];
  onToggleSmartPromise?: (promise: string) => void;
  features: Pick<PlatformFeatures, "multiSeatScene" | "buddyScene">;
  topologyMode: CabinTopologyMode;
  onTopologyModeChange: (m: CabinTopologyMode) => void;
  topologyOpen: boolean;
  onToggleTopology: () => void;
  providerSlotsDraft: string;
  onProviderSlotsDraftChange: (v: string) => void;
  isRepairishDraft: boolean;
  materialMode: CabinMaterialMode;
  onMaterialModeChange: (m: CabinMaterialMode) => void;
  inspectionFeeDraft: string;
  onInspectionFeeDraftChange: (v: string) => void;
  children?: ReactNode;
}

export default function CabinAdvancedControls(props: CabinAdvancedControlsProps) {
  const { advancedEffectiveOpen, advancedActive, onToggleAdvanced, severeWeather, onSevereWeatherChange, deliveryMode, smartPromises, selectedSmartPromises, onToggleSmartPromise, features, topologyMode, onTopologyModeChange, topologyOpen, onToggleTopology, providerSlotsDraft, onProviderSlotsDraftChange, isRepairishDraft, materialMode, onMaterialModeChange, inspectionFeeDraft, onInspectionFeeDraftChange, children } = props;
  const retentionProps: CabinRetentionControlsProps = props;
  return (
    <div className="mt-4 border-t border-[var(--color-duo-swan)] pt-3">
      <button
        type="button"
        data-testid="advanced-drawer-toggle"
        aria-expanded={advancedEffectiveOpen}
        onClick={onToggleAdvanced}
        className="inline-flex min-h-[44px] w-full items-center gap-1.5 rounded-full border border-[var(--color-duo-swan)] bg-white px-4 text-sm font-bold text-[var(--color-duo-eel)] shadow-sm hover:bg-[var(--color-duo-polar)]"
      >
        <Settings className="size-4" aria-hidden="true" />个性化特别约定（可按需勾选）
        {advancedActive && <span className="rounded-full bg-[var(--color-duo-green)] px-2 py-0.5 text-[11px] font-black text-neutral-900">已定制</span>}
        <span aria-hidden="true" className="ml-auto">{advancedEffectiveOpen ? "▴" : "▾"}</span>
      </button>
      {advancedEffectiveOpen && (
        <div className="mt-3 space-y-3" data-testid="advanced-drawer">
          {deliveryMode !== "online" && (
          <div className="rounded-3xl border border-[var(--color-duo-swan)] bg-white p-3 shadow-sm">
            <p className="flex items-center gap-1.5 text-sm font-bold text-[var(--color-duo-eel)]"><CloudRain className="size-4" aria-hidden="true" />雨雪/高温天气补贴</p>
            <p className="mt-0.5 text-[11px] leading-4 text-[var(--color-duo-wolf)]">遇到雨雪或高温难出门时，可透明追加一点补贴，全额给出行服务的师傅。</p>
            <button
              type="button"
              role="switch"
              aria-checked={severeWeather}
              onClick={() => onSevereWeatherChange(!severeWeather)}
              data-testid="severe-weather-toggle"
              className={`inline-flex min-h-[44px] items-center rounded-full px-3.5 text-xs font-bold shadow-sm ${
                severeWeather
                  ? "bg-amber-400 text-neutral-900"
                  : "border border-[var(--color-duo-swan)] bg-white text-[var(--color-duo-wolf)]"
              }`}
            >
              {severeWeather ? "已开启天气补贴 ✓" : "开启天气补贴"}
            </button>
            {severeWeather && (
              <p className="mt-1.5 text-[11px] leading-4 text-[var(--color-duo-wolf)]" data-testid="severe-weather-note">
                雨雪/高温天出行不易：参考价将透明追加 +20% 天气补贴，全额归出行服务方。
              </p>
            )}
          </div>
          )}
          {/* 多人一起约（默认一个人单干；搭子局为 0 佣金互助模式） */}
          {(features.multiSeatScene || features.buddyScene) && (<div className="rounded-3xl border border-[var(--color-duo-swan)] bg-white p-3 shadow-sm" data-testid="topology-picker">
            <button
              type="button"
              aria-expanded={topologyOpen}
              data-testid="topology-toggle"
              onClick={onToggleTopology}
              className="inline-flex min-h-[44px] items-center gap-1.5 text-sm font-bold text-[var(--color-duo-eel)]"
            >
              <Users className="mr-1 inline size-4" aria-hidden="true" />多人一起约（拼单/搭子）{topologyMode !== "one_to_one" ? `（${topologyMode === "buddy_meetup" ? "0佣金搭子局" : topologyMode}）` : ""}
              <span aria-hidden="true">{topologyOpen ? "▾" : "▸"}</span>
            </button>
            <p className="mt-0.5 text-[11px] leading-4 text-[var(--color-duo-wolf)]">一个人忙不过来时再选多人一起干，默认还是一对一。</p>
            {topologyOpen && (
              <div className="mt-1.5">
                <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="契约拓扑模式">
                  {(
                    [
                      ["one_to_one", "1 对 1（默认）"],
                      ["one_to_many", "1 对多招人"],
                      ["buddy_meetup", "0佣金搭子局"],
                    ] as const
                  ).filter(([mode]) => mode === "one_to_one" || (mode === "one_to_many" ? features.multiSeatScene : features.buddyScene)).map(([mode, label]) => (
                    <button
                      key={mode}
                      type="button"
                      role="radio"
                      aria-checked={topologyMode === mode}
                      data-testid={`topology-mode-${mode}`}
                      onClick={() => onTopologyModeChange(mode)}
                      className={`inline-flex min-h-[44px] items-center rounded-full px-3 text-xs font-bold shadow-sm ${
                        topologyMode === mode
                          ? "bg-[var(--color-duo-blue)] text-white"
                          : "border border-[var(--color-duo-swan)] bg-white text-[var(--color-duo-wolf)]"
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                {topologyMode === "one_to_many" && (
                  <label className="mt-2 flex items-center gap-2 text-xs font-medium text-[var(--color-duo-eel)]">
                    招募服务方人数
                    <input type="number" min={1} max={20} data-testid="topology-provider-slots" aria-label="服务方席位数" className="min-h-[44px] w-20 rounded-lg border border-[var(--color-duo-swan)] bg-white px-2 py-1 text-base" value={providerSlotsDraft} onChange={(e) => onProviderSlotsDraftChange(e.target.value)} />
                    <span className="text-[var(--color-duo-hare)]">每位独立占席、各算各钱</span>
                  </label>
                )}
                {topologyMode === "buddy_meetup" && (
                  <p className="mt-1.5 text-[11px] leading-4 text-[var(--color-duo-wolf)]" data-testid="buddy-mode-note">
                    0% 佣金互助搭子局：仅收 ¥1~¥5 防放鸽子守约金（碰面签到全额退回）；免费额度有限、超额缴 ¥1 诚意金；禁发公众号/楼盘/引流广告。
                  </p>
                )}
              </div>
            )}
          </div>)}
          {isRepairishDraft && (
            <div className="rounded-3xl border border-[var(--color-duo-swan)] bg-white p-3 shadow-sm" data-testid="material-mode-picker">
              <p className="flex items-center gap-1.5 text-sm font-bold text-[var(--color-duo-eel)]"><Hammer className="size-4" aria-hidden="true" />材料谁准备</p>
              <p className="mt-0.5 text-[11px] leading-4 text-[var(--color-duo-wolf)]">维修/安装类请先选好，选完会写进约定里。</p>
              <div className="mt-1.5 flex flex-wrap gap-1.5" role="radiogroup" aria-label="材料模式">
                {(
                  [
                    ["labor_only", "纯人工 · 自备材料"],
                    ["all_inclusive", "一口价包工包料"],
                    ["inspect_first", "先检测定损"],
                  ] as const
                ).map(([mode, label]) => (
                  <button
                    key={mode}
                    type="button"
                    role="radio"
                    aria-checked={materialMode === mode}
                    data-testid={`material-mode-${mode}`}
                    onClick={() => onMaterialModeChange(mode)}
                    className={`inline-flex min-h-[44px] items-center rounded-full px-3 text-xs font-bold shadow-sm ${
                      materialMode === mode
                        ? "bg-[var(--color-duo-blue)] text-white"
                        : "border border-[var(--color-duo-swan)] bg-white text-[var(--color-duo-wolf)]"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <p className="mt-1.5 text-[11px] leading-4 text-[var(--color-duo-wolf)]">
                {materialMode === "labor_only" && "自备配件错漏无法装时，仍按约付基础空跑/检测费。"}
                {materialMode === "all_inclusive" && "约定范围内工时与材料一口价；超约补充项目须先确认再施工。"}
                {materialMode === "inspect_first" && "先上门检测定损：继续修检测费抵扣，不修仅结检测费。"}
              </p>
              {(materialMode === "inspect_first" || materialMode === "labor_only") && (
                <label className="mt-1.5 flex items-center gap-2 text-xs font-medium text-[var(--color-duo-eel)]">
                  预设上门检测费（元）
                  <input
                    type="number"
                    min={0}
                    inputMode="decimal"
                    data-testid="inspection-fee-input"
                    aria-label="上门检测费"
                    className="min-h-[44px] w-24 rounded-lg border border-[var(--color-duo-swan)] bg-white px-2 py-1 text-base"
                    value={inspectionFeeDraft}
                    onChange={(e) => onInspectionFeeDraftChange(e.target.value)}
                  />
                </label>
              )}
            </div>
          )}
          {smartPromises && smartPromises.length > 0 && (
            <section className="rounded-3xl border border-[var(--color-duo-swan)] bg-white p-3 shadow-sm" data-testid="smart-promises">
              <p className="text-sm font-bold text-[var(--color-duo-eel)]">AI 为您想到的贴心小约定</p>
              <p className="mt-0.5 text-[11px] leading-4 text-[var(--color-duo-wolf)]">点一下就加进交付约定，再点一下移出，不用自己打字。</p>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {smartPromises.map((p) => {
                  const selected = selectedSmartPromises?.includes(p) ?? false;
                  return (
                    <button
                      key={p}
                      type="button"
                      aria-pressed={selected}
                      data-testid="smart-promise-chip"
                      onClick={() => onToggleSmartPromise?.(p)}
                      className={`inline-flex min-h-[44px] items-center rounded-full px-3 text-xs font-bold shadow-sm ${
                        selected
                          ? "bg-[var(--color-duo-blue)] text-white"
                          : "border border-[var(--color-duo-swan)] bg-white text-[var(--color-duo-wolf)]"
                      }`}
                    >
                      {selected ? "✓ " : ""}{p}
                    </button>
                  );
                })}
              </div>
            </section>
          )}
          <CabinRetentionControls {...retentionProps} />
          {children}
        </div>
      )}
    </div>
  );
}
