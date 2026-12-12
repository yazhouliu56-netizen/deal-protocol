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

export default function AdminCompliancePage() {
  const [logs, setLogs] = useState<AuditLog[]>([]);
  const [profiles, setProfiles] = useState<ComplianceProfile[]>([]);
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
      const j = (await res.json().catch(() => null)) as { error?: string; logs?: AuditLog[]; profiles?: ComplianceProfile[] } | null;
      if (!res.ok || !j) {
        setErr(j?.error ?? `合规数据加载失败（${res.status}）`);
        return;
      }
      setLogs(j.logs ?? []);
      setProfiles(j.profiles ?? []);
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
              {["demands.create", "interpret", "pricing.estimate", "contracts.negotiate", "contracts.review", "skills.audit", "growth.ammo", "chat"].map((s) => (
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
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
