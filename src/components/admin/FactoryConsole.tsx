"use client";

import { useState, useEffect, useCallback } from "react";
import { toast } from "@/base/platform/toast";
import { trackMetric } from "@/lib/track-metric";
import type { IHolographicAmmoConfig } from "@/types/ammo-schema";
import { DEFAULT_COMMISSION_POLICY } from "@/base/pricing/commission";

/**
 * 工厂控制台（模块9 重塑为真配置治理台）：
 * - 一句话生成品类（POST /api/ammo/generate：LLM→校验→组装→落库 trial）；
 * - 模板治理：直读 ammo_templates 全部行（官方/trial/停用分栏），点开任意模板
 *   编辑价值类型/定价区间/地板价/抽佣覆盖/三档体验价/引导问题/别名/证据删减并落库——
 *   读取路径直查库，保存即全站生效（无进程缓存需失效）。
 * - trial 治理动作：转正为官方标准、合并归类进已有模板、停用/启用。
 * （旧浏览器 localStorage 假货架已退役删除，见 CONVERGENCE-LOG。）
 */

interface FactoryResult {
  ammoId: string;
  category: string;
  holographic: Record<string, unknown>;
  config?: IHolographicAmmoConfig;
}

/** 定价人话（纯函数，可单测）。 */
export function pricingText(h: Record<string, unknown>): string {
  const p = h.pricingModel as { kind?: string; amountYuan?: number; rateYuan?: number; minHours?: number; perSeatYuan?: number; minSeats?: number } | undefined;
  if (!p || typeof p.kind !== "string") return "见配置";
  if (p.kind === "FIXED") return `一口价 ¥${p.amountYuan ?? "?"}`;
  if (p.kind === "HOURLY") return `时薪 ¥${p.rateYuan ?? "?"}/时（≥${p.minHours ?? "?"}时）`;
  if (p.kind === "PER_SEAT") return `按位 ¥${p.perSeatYuan ?? "?"}/位（≥${p.minSeats ?? "?"}位）`;
  return "公式计价（见配置）";
}

/** 字符串数组收敛（纯函数，可单测）。 */
export function strList(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}

interface TemplateRow {
  ammo_id: string;
  category: string;
  version: string;
  source: string;
  enabled: boolean;
  value_type: string;
  pricing_config: Record<string, unknown>;
  guide_questions: Array<Record<string, unknown>>;
  aliases: string[];
  lifecycle_status: string;
  merged_into_ammo_id: string | null;
  definition?: Record<string, unknown> | null;
}

type GovFilter = "all" | "official" | "trial" | "disabled";

const inputCls =
  "min-h-[40px] w-full rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-sm text-slate-900 outline-none focus:border-sky-400";
const labelCls = "block text-xs font-bold text-slate-500";

export default function FactoryConsole() {
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<FactoryResult | null>(null);
  const [pilots, setPilots] = useState<FactoryResult[]>([]);
  // 模块9 治理台状态
  const [templates, setTemplates] = useState<TemplateRow[]>([]);
  const [govFilter, setGovFilter] = useState<GovFilter>("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [mergeTarget, setMergeTarget] = useState("");

  const loadTemplates = useCallback(async () => {
    try {
      const r = await fetch("/api/admin/ammo-templates");
      const j = (await r.json().catch(() => null)) as { templates?: TemplateRow[] } | null;
      if (r.ok && j?.templates) setTemplates(j.templates);
    } catch {
      /* 列表失败不阻断生成卡 */
    }
  }, []);
  useEffect(() => {
    void (async () => {
      await loadTemplates();
    })();
  }, [loadTemplates]);

  async function generate() {
    const p = prompt.trim();
    if (!p || busy) return;
    setBusy(true);
    setError("");
    setResult(null);
    try {
      const res = await fetch("/api/ammo/generate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ prompt: p }),
      });
      const data = (await res.json().catch(() => ({}))) as FactoryResult & { ok?: boolean; error?: string; errors?: string[] };
      if (!res.ok || data.ok === false) {
        setError(data.error ?? data.errors?.join("；") ?? `生成失败（${res.status}）`);
        return;
      }
      setResult({ ammoId: data.ammoId, category: data.category, holographic: data.holographic ?? {}, config: (data as { config?: IHolographicAmmoConfig }).config });
      void loadTemplates();
    } catch {
      setError("网络异常，稍后重试");
    } finally {
      setBusy(false);
    }
  }

  function confirmPilot() {
    if (!result) return;
    setPilots((list) => (list.some((x) => x.ammoId === result.ammoId) ? list : [...list, result]));
    try {
      trackMetric("factory.generated", 1, { ammoId: result.ammoId });
    } catch {}
  }

  const h = result?.holographic ?? {};
  const fuze = (h.fuzePolicy as { kind?: string } | undefined)?.kind ?? "—";
  const hooks = strList(h.forwardHooks);
  const sensors = strList(h.requiredSensors);
  const fields = ((h.formSchema as { fields?: { key?: string }[] } | undefined)?.fields ?? [])
    .map((f) => f?.key)
    .filter((k): k is string => typeof k === "string");

  const filtered = templates.filter((t) => {
    if (govFilter === "all") return true;
    if (govFilter === "official") return t.lifecycle_status === "official";
    if (govFilter === "trial") return t.lifecycle_status === "trial";
    return t.lifecycle_status === "disabled" || t.enabled === false;
  });
  const selected = templates.find((t) => t.ammo_id === selectedId) ?? null;

  async function saveTemplate() {
    if (!selected) return;
    setSaving(true);
    try {
      const pc = (selected.pricing_config ?? {}) as Record<string, unknown>;
      const num = (v: unknown) => {
        const n = Number(v);
        return Number.isFinite(n) && n > 0 ? n : undefined;
      };
      const tiersIn = (pc.experientialTiers ?? {}) as Record<string, unknown>;
      const body = {
        valueType: selected.value_type,
        pricingConfig: {
          minYuan: num(pc.minYuan),
          maxYuan: num(pc.maxYuan),
          recYuan: num(pc.recYuan),
          floorYuan: num(pc.floorYuan),
          unitMinutes: num(pc.unitMinutes),
          commissionRateOverride: num(pc.commissionRateOverride),
          warrantyDays: num(pc.warrantyDays),
          maintenanceCycleDays: num(pc.maintenanceCycleDays),
          experientialTiers: {
            comfort: num(tiersIn.comfort),
            premium: num(tiersIn.premium),
            bespoke: num(tiersIn.bespoke),
          },
        },
        guideQuestions: selected.guide_questions,
        aliases: selected.aliases,
        droppedEvidenceTypes: strList((selected.definition as { droppedEvidenceTypes?: unknown } | null)?.droppedEvidenceTypes),
        complexStages: ((selected.definition as { fundingMode?: string } | null)?.fundingMode ?? "full_prepay") === "milestone_staged",
      };
      const res = await fetch(`/api/admin/ammo-templates/${encodeURIComponent(selected.ammo_id)}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const j = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(j.error ?? `保存失败（${res.status}）`);
      toast("模板已保存并立即全站生效", "success");
      await loadTemplates();
    } catch (e) {
      toast(e instanceof Error ? e.message : "保存失败", "error");
    } finally {
      setSaving(false);
    }
  }

  async function govAction(action: "graduate" | "disable" | "enable" | "merge") {
    if (!selected) return;
    if (action === "merge" && !mergeTarget) {
      toast("请选择合并目标模板", "error");
      return;
    }
    setSaving(true);
    try {
      const res = await fetch(`/api/admin/ammo-templates/${encodeURIComponent(selected.ammo_id)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action, targetAmmoId: action === "merge" ? mergeTarget : undefined }),
      });
      const j = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(j.error ?? `操作失败（${res.status}）`);
      toast(action === "graduate" ? "已转正为官方标准模板" : action === "merge" ? "已合并归类" : "治理动作已生效", "success");
      setMergeTarget("");
      await loadTemplates();
    } catch (e) {
      toast(e instanceof Error ? e.message : "操作失败", "error");
    } finally {
      setSaving(false);
    }
  }

  const setField = (patch: Partial<TemplateRow>) => {
    if (!selected) return;
    setTemplates((prev) => prev.map((t) => (t.ammo_id === selected.ammo_id ? { ...t, ...patch } : t)));
  };
  const setPricing = (patch: Record<string, unknown>) => {
    if (!selected) return;
    setField({ pricing_config: { ...(selected.pricing_config ?? {}), ...patch } });
  };
  const pcOf = (selected?.pricing_config ?? {}) as Record<string, unknown>;
  const tiersOf = (pcOf.experientialTiers ?? {}) as Record<string, unknown>;

  return (
    <div data-testid="factory-console" className="space-y-4">
      <div className="flex gap-2">
        <input
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void generate();
          }}
          aria-label="一句话开品类"
          placeholder="如：上门给猫洗澡"
          className="flex-1 min-w-0 rounded-xl border-2 border-slate-200 px-3 py-2 text-sm outline-none focus:border-sky-400"
        />
        <button
          onClick={() => void generate()}
          disabled={busy || !prompt.trim()}
          aria-label="生成品类"
          className="rounded-xl bg-sky-500 px-4 py-2 text-sm font-extrabold text-white disabled:opacity-40"
        >
          {busy ? "生成中…" : "生成品类"}
        </button>
      </div>
      {error && (
        <p role="alert" className="text-xs font-bold text-red-500">
          {error}
        </p>
      )}
      {result && (
        <div data-testid="factory-card" className="rounded-2xl border-2 border-sky-200 bg-sky-50 p-3 text-sm">
          <p className="font-extrabold">
            {result.category}
            <span className="ml-2 rounded-full bg-amber-100 px-2 py-0.5 text-xs font-bold text-amber-700">
              试运行·已落库
            </span>
          </p>
          <p className="mt-1 text-xs text-slate-600">ID {result.ammoId}</p>
          <ul className="mt-2 space-y-1 text-xs text-slate-700">
            <li>定价：{pricingText(h)}</li>
            <li>风控引信：{fuze}</li>
            <li>履约环节：{hooks.length > 0 ? hooks.join(" / ") : "无"}</li>
            <li>传感：{sensors.length > 0 ? sensors.join(" / ") : "无"}</li>
            <li>验收字段：{fields.length > 0 ? fields.join("、") : "无"}</li>
          </ul>
          <button
            onClick={confirmPilot}
            aria-label="确认试运行"
            className="mt-2 w-full rounded-xl bg-emerald-500 py-2 text-sm font-extrabold text-white"
          >
            确认试运行
          </button>
          <p className="mt-1 text-xs text-slate-400">确认即上架：模板已落库为 trial 试运行，可在下方治理台编辑转正。</p>
        </div>
      )}
      {pilots.length > 0 && (
        <div data-testid="factory-pilots" className="rounded-2xl border border-slate-200 p-3 text-sm">
          <p className="text-xs font-bold text-slate-500">本机试运行品类（{pilots.length}）</p>
          {pilots.map((p) => (
            <p key={p.ammoId} className="mt-1 text-xs">
              {p.category} · {p.ammoId}
            </p>
          ))}
        </div>
      )}

      {/* 模块9 模板治理台：全部模板分栏 + 点开编辑落库 + 试运行治理动作 */}
      <div className="rounded-2xl border border-slate-200 bg-white p-4" data-testid="ammo-governance">
        <p className="text-sm font-extrabold text-slate-900">行业模板治理台（改库即全站生效）</p>
        <div className="mt-2 flex flex-wrap gap-1.5" role="tablist" aria-label="模板分类筛选">
          {([
            ["all", "全部"],
            ["official", "官方标准"],
            ["trial", "动态试运行"],
            ["disabled", "已停用"],
          ] as Array<[GovFilter, string]>).map(([k, label]) => (
            <button
              key={k}
              type="button"
              role="tab"
              aria-selected={govFilter === k}
              data-testid={`gov-filter-${k}`}
              onClick={() => setGovFilter(k)}
              className={`inline-flex min-h-[36px] items-center rounded-full px-3 text-xs font-bold ${govFilter === k ? "bg-slate-900 text-white" : "bg-slate-100 text-slate-600 hover:bg-slate-200"}`}
            >
              {label}
            </button>
          ))}
        </div>
        <ul className="mt-3 space-y-1.5">
          {filtered.length === 0 && <li className="text-xs text-slate-400">该分类下暂无模板</li>}
          {filtered.map((t) => (
            <li key={t.ammo_id}>
              <button
                type="button"
                data-testid="gov-template-row"
                onClick={() => setSelectedId(t.ammo_id)}
                className={`flex w-full flex-wrap items-center gap-2 rounded-xl border px-3 py-2 text-left text-xs ${selectedId === t.ammo_id ? "border-sky-400 bg-sky-50" : "border-slate-200 bg-white hover:bg-slate-50"}`}
              >
                <b className="text-slate-900">{t.category}</b>
                <span className="font-mono text-slate-500">{t.ammo_id}</span>
                <span className="rounded-full bg-slate-100 px-2 py-0.5 font-bold text-slate-600">
                  {t.lifecycle_status === "official" ? "官方标准" : t.lifecycle_status === "trial" ? "试运行" : t.lifecycle_status === "merged" ? "已合并" : "已停用"}
                </span>
                <span className="rounded-full bg-slate-100 px-2 py-0.5 text-slate-600">
                  {t.value_type === "experiential" ? "情绪价值型" : t.value_type === "hybrid" ? "混合型" : "功能型"}
                </span>
                <span className="text-slate-500">
                  参考 ¥{String((t.pricing_config as { recYuan?: unknown })?.recYuan ?? "—")}
                </span>
              </button>
            </li>
          ))}
        </ul>

        {selected && (
          <div className="mt-4 space-y-3 rounded-2xl border border-sky-200 bg-sky-50/60 p-4" data-testid="gov-editor">
            <p className="text-sm font-extrabold text-slate-900">
              编辑模板：{selected.category} <span className="font-mono text-xs font-normal text-slate-500">{selected.ammo_id}</span>
            </p>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className={labelCls}>
                价值类型
                <select
                  aria-label="价值类型"
                  data-testid="gov-value-type"
                  value={selected.value_type}
                  onChange={(e) => setField({ value_type: e.target.value })}
                  className={inputCls + " mt-1"}
                >
                  <option value="functional">功能型（刚需）</option>
                  <option value="experiential">情绪/体验型</option>
                  <option value="hybrid">混合型</option>
                </select>
              </label>
              <label className={labelCls}>
                行业抽佣覆盖（0–1，可空=全站默认）
                <input
                  aria-label="行业抽佣覆盖"
                  data-testid="gov-commission"
                  inputMode="decimal"
                  value={String(pcOf.commissionRateOverride ?? "")}
                  onChange={(e) => setPricing({ commissionRateOverride: e.target.value })}
                  placeholder="如 0.15"
                  className={inputCls + " mt-1"}
                />
                <span className="mt-1 block text-xs font-normal text-slate-500">填写后替换该行业基础费率；全站基础费率 {Math.round(DEFAULT_COMMISSION_POLICY.onlineRate * 100)}%~{Math.round(DEFAULT_COMMISSION_POLICY.experientialRate * 100)}% 与单笔封顶 ¥{DEFAULT_COMMISSION_POLICY.capYuanPerOrder} 仍按四维策略执行（/admin/config 可调）。</span>
              </label>
              <label className={labelCls}>
                起步参考价（元）
                <input aria-label="起步参考价" data-testid="gov-rec" inputMode="decimal" value={String(pcOf.recYuan ?? "")} onChange={(e) => setPricing({ recYuan: e.target.value })} className={inputCls + " mt-1"} />
              </label>
              <label className={labelCls}>
                区间下限（元）
                <input aria-label="区间下限" data-testid="gov-min" inputMode="decimal" value={String(pcOf.minYuan ?? "")} onChange={(e) => setPricing({ minYuan: e.target.value })} className={inputCls + " mt-1"} />
              </label>
              <label className={labelCls}>
                区间上限（元）
                <input aria-label="区间上限" data-testid="gov-max" inputMode="decimal" value={String(pcOf.maxYuan ?? "")} onChange={(e) => setPricing({ maxYuan: e.target.value })} className={inputCls + " mt-1"} />
              </label>
              <label className={labelCls}>
                地板价（元，低于禁发）
                <input aria-label="地板价" data-testid="gov-floor" inputMode="decimal" value={String(pcOf.floorYuan ?? "")} onChange={(e) => setPricing({ floorYuan: e.target.value })} className={inputCls + " mt-1"} />
              </label>
              <label className={labelCls}>
                小时基准分钟数
                <input aria-label="小时基准分钟数" data-testid="gov-unit" inputMode="numeric" value={String(pcOf.unitMinutes ?? "")} onChange={(e) => setPricing({ unitMinutes: e.target.value })} className={inputCls + " mt-1"} />
              </label>
              <label className={labelCls}>
                质保天数（批17B，建约快照锁定）
                <input aria-label="质保天数" data-testid="gov-warranty-days" inputMode="numeric" value={String(pcOf.warrantyDays ?? "")} onChange={(e) => setPricing({ warrantyDays: e.target.value })} placeholder="0=无质保" className={inputCls + " mt-1"} />
                <span className="mt-1 block text-xs font-normal text-slate-500">建约时快照进合同 terms；改值只影响新单，存量合同质保期不变。</span>
              </label>
              <label className={labelCls}>
                保养周期（天，批18档案唤醒）
                <input aria-label="保养周期天数" data-testid="gov-maintenance-days" inputMode="numeric" value={String(pcOf.maintenanceCycleDays ?? "")} onChange={(e) => setPricing({ maintenanceCycleDays: e.target.value })} placeholder="0=不唤醒" className={inputCls + " mt-1"} />
                <span className="mt-1 block text-xs font-normal text-slate-500">结案满周期后在买家服务档案高亮提醒并每日发一次站内唤醒（每单至多1次）。</span>
              </label>
              <label className={labelCls}>
                默认复杂分期
                <select
                  aria-label="默认复杂分期"
                  data-testid="gov-complex"
                  value={((selected.definition as { fundingMode?: string } | null)?.fundingMode ?? "full_prepay") === "milestone_staged" ? "on" : "off"}
                  onChange={(e) => {
                    const def = { ...(((selected.definition ?? {}) as Record<string, unknown>)) };
                    def.fundingMode = e.target.value === "on" ? "milestone_staged" : "full_prepay";
                    setField({ definition: def });
                  }}
                  className={inputCls + " mt-1"}
                >
                  <option value="off">单期交付</option>
                  <option value="on">分期验收</option>
                </select>
              </label>
            </div>
            <div className="grid gap-3 sm:grid-cols-3">
              <label className={labelCls}>
                标准舒适档（情绪型）
                <input aria-label="标准舒适档" data-testid="gov-tier-comfort" inputMode="decimal" value={String(tiersOf.comfort ?? "")} onChange={(e) => setPricing({ experientialTiers: { ...tiersOf, comfort: e.target.value } })} className={inputCls + " mt-1"} />
              </label>
              <label className={labelCls}>
                资深口碑档
                <input aria-label="资深口碑档" data-testid="gov-tier-premium" inputMode="decimal" value={String(tiersOf.premium ?? "")} onChange={(e) => setPricing({ experientialTiers: { ...tiersOf, premium: e.target.value } })} className={inputCls + " mt-1"} />
              </label>
              <label className={labelCls}>
                专属定制档
                <input aria-label="专属定制档" data-testid="gov-tier-bespoke" inputMode="decimal" value={String(tiersOf.bespoke ?? "")} onChange={(e) => setPricing({ experientialTiers: { ...tiersOf, bespoke: e.target.value } })} className={inputCls + " mt-1"} />
              </label>
            </div>
            <label className={labelCls}>
              核心引导问题（JSON 数组）
              <textarea
                aria-label="核心引导问题"
                data-testid="gov-guides"
                rows={4}
                value={JSON.stringify(selected.guide_questions ?? [], null, 1)}
                onChange={(e) => {
                  try {
                    const parsed = JSON.parse(e.target.value) as unknown;
                    if (Array.isArray(parsed)) setField({ guide_questions: parsed as Array<Record<string, unknown>> });
                  } catch {
                    /* 编辑中允许暂时非法，保存时再校验 */
                  }
                }}
                className={inputCls + " mt-1 font-mono text-xs"}
              />
            </label>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className={labelCls}>
                同义别名（逗号分隔）
                <input
                  aria-label="同义别名"
                  data-testid="gov-aliases"
                  value={(selected.aliases ?? []).join("，")}
                  onChange={(e) => setField({ aliases: e.target.value.split(/[，,]/).map((s) => s.trim()).filter(Boolean) })}
                  className={inputCls + " mt-1"}
                />
              </label>
              <label className={labelCls}>
                删减证据类型（逗号分隔，可控覆盖）
                <input
                  aria-label="删减证据类型"
                  data-testid="gov-drop-evidence"
                  value={strList((selected.definition as { droppedEvidenceTypes?: unknown } | null)?.droppedEvidenceTypes).join("，")}
                  onChange={(e) => {
                    const def = { ...(((selected.definition ?? {}) as Record<string, unknown>)) };
                    def.droppedEvidenceTypes = e.target.value.split(/[，,]/).map((s) => s.trim()).filter(Boolean);
                    setField({ definition: def });
                  }}
                  className={inputCls + " mt-1"}
                />
              </label>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                data-testid="gov-save"
                disabled={saving}
                onClick={() => void saveTemplate()}
                className="min-h-[44px] rounded-xl bg-sky-600 px-4 text-sm font-extrabold text-white disabled:opacity-40"
              >
                {saving ? "保存中…" : "保存并立即生效"}
              </button>
              {selected.lifecycle_status === "trial" && (
                <>
                  <button type="button" data-testid="gov-graduate" disabled={saving} onClick={() => void govAction("graduate")} className="min-h-[44px] rounded-xl bg-emerald-600 px-4 text-sm font-extrabold text-white disabled:opacity-40">
                    转正为官方标准
                  </button>
                  <span className="flex items-center gap-1.5">
                    <select
                      aria-label="合并目标模板"
                      data-testid="gov-merge-target"
                      value={mergeTarget}
                      onChange={(e) => setMergeTarget(e.target.value)}
                      className="min-h-[44px] rounded-xl border border-slate-200 bg-white px-2 text-xs"
                    >
                      <option value="">选择归并目标…</option>
                      {templates.filter((t) => t.ammo_id !== selected.ammo_id && t.lifecycle_status !== "merged").map((t) => (
                        <option key={t.ammo_id} value={t.ammo_id}>{t.category}（{t.ammo_id}）</option>
                      ))}
                    </select>
                    <button type="button" data-testid="gov-merge" disabled={saving} onClick={() => void govAction("merge")} className="min-h-[44px] rounded-xl border border-amber-300 bg-amber-50 px-3 text-xs font-bold text-amber-800 disabled:opacity-40">
                      合并归类
                    </button>
                  </span>
                </>
              )}
              {selected.enabled ? (
                <button type="button" data-testid="gov-disable" disabled={saving} onClick={() => void govAction("disable")} className="min-h-[44px] rounded-xl border border-red-200 bg-white px-4 text-sm font-bold text-red-700 disabled:opacity-40">
                  停用模板
                </button>
              ) : (
                <button type="button" data-testid="gov-enable" disabled={saving} onClick={() => void govAction("enable")} className="min-h-[44px] rounded-xl border border-emerald-200 bg-white px-4 text-sm font-bold text-emerald-700 disabled:opacity-40">
                  启用模板
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
