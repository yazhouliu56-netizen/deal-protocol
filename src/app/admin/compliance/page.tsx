"use client";

import { useCallback, useEffect, useState } from "react";

interface AuditLog {
  id: string;
  source: string;
  tier: string;
  reasons: string[] | null;
  masked_excerpt: string | null;
  category_key: string | null;
  region_code: string;
  created_at: string;
}
interface ComplianceProfile {
  id: string;
  region_code: string;
  category_key: string;
  hard_block_enabled: boolean;
  attire_policy: string;
  age_policy: string;
  notes: string | null;
}
interface WhitelistEntry {
  id: string;
  pattern: string;
  scene: string;
  reason: string;
  source: string;
  enabled: boolean;
  ai_reviewed: boolean;
}

export default function AdminCompliancePage() {
  const [logs, setLogs] = useState<AuditLog[]>([]);
  const [profiles, setProfiles] = useState<ComplianceProfile[]>([]);
  const [whitelist, setWhitelist] = useState<WhitelistEntry[]>([]);
  const [aiAdvice, setAiAdvice] = useState<Record<string, { verdict: string; reason: string; pattern: string }>>({});
  const [busyLogId, setBusyLogId] = useState("");
  const [tier, setTier] = useState("");
  const [source, setSource] = useState("");
  const [err, setErr] = useState("");
  const [loading, setLoading] = useState(true);
  const [savingId, setSavingId] = useState("");
  const [msg, setMsg] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setErr("");
    try {
      const qs = new URLSearchParams({ days: "30" });
      if (tier) qs.set("tier", tier);
      if (source) qs.set("source", source);
      const res = await fetch(`/api/admin/compliance?${qs.toString()}`);
      const j = (await res.json().catch(() => null)) as { error?: string; logs?: AuditLog[]; profiles?: ComplianceProfile[]; whitelist?: WhitelistEntry[] } | null;
      if (!res.ok || !j) {
        setErr(j?.error ?? `合规数据加载失败（${res.status}）`);
        return;
      }
      setLogs(j.logs ?? []);
      setProfiles(j.profiles ?? []);
      setWhitelist(j.whitelist ?? []);
    } catch {
      setErr("合规数据加载失败（网络异常）");
    } finally {
      setLoading(false);
    }
  }, [tier, source]);

  useEffect(() => {
    queueMicrotask(() => {
      void load();
    });
  }, [load]);

  const patchProfile = async (p: ComplianceProfile, patch: Partial<{ attirePolicy: string; agePolicy: string; hardBlockEnabled: boolean }>) => {
    setSavingId(p.id);
    setMsg("");
    try {
      const res = await fetch("/api/admin/compliance", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: p.id, ...patch }),
      });
      const j = (await res.json().catch(() => null)) as { error?: string } | null;
      if (!res.ok) {
        setMsg(j?.error ?? "保存失败");
        return;
      }
      setMsg(`已保存 ${p.region_code}/${p.category_key} 的策略调整`);
      void load();
    } finally {
      setSavingId("");
    }
  };

  // 模块10 标记误判 · 加白放行：以摘录清洗后的词条建白名单（场景=命中类目），保存即全站判定放行
  const addWhitelist = async (pattern: string, scene: string, source: string, aiReviewed: boolean) => {
    const clean = pattern.replace(/[*]/g, "").replace(/\s+/g, " ").trim().slice(0, 60);
    if (!clean) {
      setMsg("摘录为空，无法提取白名单词条，请人工填写后再标记");
      return;
    }
    const res = await fetch("/api/admin/compliance", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ pattern: clean, scene, reason: `误判加白（来源 ${source}）`, source, aiReviewed }),
    });
    const j = (await res.json().catch(() => null)) as { error?: string } | null;
    if (!res.ok) {
      setMsg(j?.error ?? "加白失败");
      return;
    }
    setMsg(`已加入白名单：「${clean}」，判定即刻放行`);
    void load();
  };

  const runAiRecheck = async (l: AuditLog) => {
    setBusyLogId(l.id);
    try {
      const res = await fetch("/api/admin/compliance/ai-recheck", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: l.id, excerpt: l.masked_excerpt ?? "", reasons: l.reasons ?? [], categoryKey: l.category_key ?? "" }),
      });
      const j = (await res.json().catch(() => null)) as { verdict?: string; reason?: string; pattern?: string } | null;
      if (j) {
        setAiAdvice((prev) => ({ ...prev, [l.id]: { verdict: j.verdict ?? "keep", reason: j.reason ?? "", pattern: j.pattern ?? "" } }));
      }
    } catch {
      setAiAdvice((prev) => ({ ...prev, [l.id]: { verdict: "keep", reason: "AI 二审暂不可用，可人工判断", pattern: "" } }));
    } finally {
      setBusyLogId("");
    }
  };

  const selectCls =
    "min-h-[44px] rounded-xl border border-[var(--color-duo-swan)] bg-white px-3 text-base text-[var(--color-duo-eel)]";

  return (
    <div className="space-y-5" data-testid="admin-compliance">
      <header>
        <h1 className="text-2xl font-bold text-[var(--color-duo-eel)]">合规审计与地区策略</h1>
        <p className="mt-1 text-sm text-[var(--color-duo-wolf)]">
          三级合规命中审计（近 30 天，脱敏摘录）与地区/品类策略配置。🔴 硬拦截 · 🟠 场景提示。
        </p>
      </header>

      {err && (
        <p className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700" role="alert">
          {err}
        </p>
      )}
      {msg && (
        <p className="rounded-2xl bg-[var(--color-duo-blue-mist)] px-4 py-3 text-sm text-[var(--color-duo-blue-ink)]" role="status">
          {msg}
        </p>
      )}

      <section className="rounded-2xl border border-[var(--color-duo-swan)] bg-white p-5">
        <h2 className="text-sm font-bold text-[var(--color-duo-eel)]">地区 / 品类策略档案</h2>
        <div className="mt-3 space-y-3">
          {profiles.map((p) => (
            <div key={p.id} className="flex flex-wrap items-end gap-3 rounded-xl bg-[var(--color-duo-polar)] px-4 py-3" data-testid="compliance-profile">
              <div className="min-w-[140px]">
                <p className="text-sm font-bold text-[var(--color-duo-eel)]">
                  {p.region_code} · {p.category_key}
                </p>
                <p className="text-[11px] text-[var(--color-duo-wolf)]">{p.notes ?? ""}</p>
              </div>
              <label className="text-xs text-[var(--color-duo-wolf)]">
                着装策略
                <select
                  aria-label={`着装策略 ${p.region_code}`}
                  value={p.attire_policy}
                  disabled={savingId === p.id}
                  onChange={(e) => void patchProfile(p, { attirePolicy: e.target.value })}
                  className={selectCls + " mt-1 block"}
                >
                  <option value="allow">放行</option>
                  <option value="warn">场景提示</option>
                  <option value="block">硬拦截</option>
                </select>
              </label>
              <label className="text-xs text-[var(--color-duo-wolf)]">
                年龄筛选策略
                <select
                  aria-label={`年龄策略 ${p.region_code}`}
                  value={p.age_policy}
                  disabled={savingId === p.id}
                  onChange={(e) => void patchProfile(p, { agePolicy: e.target.value })}
                  className={selectCls + " mt-1 block"}
                >
                  <option value="allow">放行</option>
                  <option value="warn">场景提示</option>
                  <option value="block">硬拦截</option>
                </select>
              </label>
              <label className="flex min-h-[44px] items-center gap-2 text-xs text-[var(--color-duo-wolf)]">
                <input
                  type="checkbox"
                  aria-label={`违法红线硬拦截 ${p.region_code}`}
                  checked={p.hard_block_enabled}
                  disabled={savingId === p.id}
                  onChange={(e) => void patchProfile(p, { hardBlockEnabled: e.target.checked })}
                  className="size-5"
                />
                违法红线硬拦截
              </label>
            </div>
          ))}
          {profiles.length === 0 && !loading && <p className="text-sm text-[var(--color-duo-wolf)]">暂无策略档案（默认地区档案应在迁移中预置，缺失请检查种子/迁移应用）。</p>}
        </div>
      </section>

      <section className="rounded-2xl border border-[var(--color-duo-swan)] bg-white p-5">
        <div className="flex flex-wrap items-end gap-3">
          <h2 className="text-sm font-bold text-[var(--color-duo-eel)]">命中审计日志（{logs.length} 条）</h2>
          <label className="text-xs text-[var(--color-duo-wolf)]">
            档位
            <select aria-label="按档位筛选" value={tier} onChange={(e) => setTier(e.target.value)} className={selectCls + " mt-1 block"}>
              <option value="">全部</option>
              <option value="hard">🔴 硬拦截</option>
              <option value="soft">🟠 场景提示</option>
            </select>
          </label>
          <label className="text-xs text-[var(--color-duo-wolf)]">
            来源
            <select aria-label="按来源筛选" value={source} onChange={(e) => setSource(e.target.value)} className={selectCls + " mt-1 block"}>
              <option value="">全部</option>
              {["demands.create", "interpret", "pricing.estimate", "contracts.negotiate", "contracts.review", "demands.quotes", "milestones.revision", "address_book", "user_appeal", "skills.audit", "growth.ammo", "chat"].map((s) => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
          </label>
        </div>
        {loading ? (
          <p className="py-8 text-center text-sm text-[var(--color-duo-wolf)]">加载中…</p>
        ) : logs.length === 0 ? (
          <p className="py-8 text-center text-sm text-[var(--color-duo-wolf)]">近 30 天暂无合规命中记录。</p>
        ) : (
          <ul className="mt-3 space-y-2">
            {logs.map((l) => (
              <li key={l.id} className="flex flex-wrap items-baseline gap-2 border-b border-[var(--color-duo-polar)] pb-2 text-sm" data-testid="audit-row">
                <span className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${l.tier === "hard" ? "bg-red-100 text-red-700" : "bg-amber-100 text-amber-800"}`}>
                  {l.tier === "hard" ? "🔴 硬拦截" : "🟠 场景提示"}
                </span>
                <span className="font-mono text-xs text-[var(--color-duo-wolf)]">{l.source}</span>
                <span className="text-[var(--color-duo-wolf)]">{(l.reasons ?? []).join("、")}</span>
                <span className="text-[var(--color-duo-hare)]">{l.category_key ?? ""}</span>
                <span className="ml-auto text-[11px] text-[var(--color-duo-hare)]">{l.created_at.slice(0, 16).replace("T", " ")}</span>
                {l.masked_excerpt && <span className="w-full text-xs text-[var(--color-duo-wolf)]">摘要：{l.masked_excerpt}</span>}
                <span className="flex w-full flex-wrap gap-1.5">
                  <button
                    type="button"
                    data-testid="audit-whitelist-btn"
                    disabled={busyLogId === l.id}
                    onClick={() => void addWhitelist(l.masked_excerpt ?? "", l.category_key ?? "", "admin", false)}
                    className="inline-flex min-h-[36px] items-center rounded-full border border-[var(--color-duo-blue)] bg-white px-3 text-xs font-bold text-[var(--color-duo-blue-ink)] disabled:opacity-50"
                  >
                    标记误判 · 加白放行
                  </button>
                  <button
                    type="button"
                    data-testid="audit-ai-btn"
                    disabled={busyLogId === l.id}
                    onClick={() => void runAiRecheck(l)}
                    className="inline-flex min-h-[36px] items-center rounded-full bg-[var(--color-duo-blue-mist)] px-3 text-xs font-bold text-[var(--color-duo-blue-ink)] disabled:opacity-50"
                  >
                    {busyLogId === l.id ? "AI 复核中…" : "🤖 AI 合规二审"}
                  </button>
                  {aiAdvice[l.id] && (
                    <span className="flex flex-wrap items-center gap-1.5 text-xs text-[var(--color-duo-wolf)]" data-testid="audit-ai-advice">
                      AI 建议：{aiAdvice[l.id].verdict === "whitelist" ? "加入场景白名单" : "维持提示"}——{aiAdvice[l.id].reason}
                      {aiAdvice[l.id].verdict === "whitelist" && (
                        <button
                          type="button"
                          data-testid="audit-ai-adopt"
                          onClick={() => void addWhitelist(aiAdvice[l.id].pattern || l.masked_excerpt || "", l.category_key ?? "", "ai-recheck", true)}
                          className="inline-flex min-h-[32px] items-center rounded-full bg-[var(--color-duo-green)] px-3 text-xs font-bold text-neutral-900"
                        >
                          采纳加白
                        </button>
                      )}
                    </span>
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* 模块10 白名单豁免区 */}
      <section className="rounded-2xl border border-[var(--color-duo-swan)] bg-white p-5" data-testid="whitelist-section">
        <h2 className="text-sm font-bold text-[var(--color-duo-eel)]">豁免白名单（{whitelist.length} 条）</h2>
        <p className="mt-1 text-xs text-[var(--color-duo-wolf)]">命中白名单词条（场景相符）的文本优先放行，压过一切合规档位。AI 复核加白带标记可追溯。</p>
        <ul className="mt-3 space-y-1.5">
          {whitelist.length === 0 && <li className="text-xs text-[var(--color-duo-wolf)]">暂无白名单条目</li>}
          {whitelist.map((w) => (
            <li key={w.id} className="flex flex-wrap items-baseline gap-2 border-b border-[var(--color-duo-polar)] pb-1.5 text-xs" data-testid="whitelist-row">
              <span className="font-bold text-[var(--color-duo-eel)]">「{w.pattern}」</span>
              {w.scene && <span className="text-[var(--color-duo-wolf)]">场景：{w.scene}</span>}
              <span className="text-[var(--color-duo-hare)]">{w.source}{w.ai_reviewed ? " · AI 复核" : ""}{w.reason ? ` · ${w.reason}` : ""}</span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
