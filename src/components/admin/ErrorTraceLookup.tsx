"use client";

/**
 * 管理后台按短追踪码排查小组件（第 5 刀）：输入 REF-XXXXXXXX → GET /api/admin/error-traces 精确检索。
 * 接口侧管理员严格鉴权 + 只回无 PII 诊断记录；本组件只做检索与列表呈现。
 */
import { useState } from "react";
import { Search } from "lucide-react";

interface TraceRecord {
  id: string | null;
  ref: string | null;
  route: string;
  kind: string;
  source: string;
  digest: string | null;
  at: string | null;
}

export default function ErrorTraceLookup() {
  const [refInput, setRefInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [traces, setTraces] = useState<TraceRecord[] | null>(null);

  const onSearch = async () => {
    const ref = refInput.trim().toUpperCase();
    if (!ref) return;
    setBusy(true);
    setErr("");
    setTraces(null);
    try {
      const r = await fetch(`/api/admin/error-traces?ref=${encodeURIComponent(ref)}`);
      const j = (await r.json().catch(() => null)) as { traces?: TraceRecord[]; error?: string } | null;
      if (!r.ok || !j) {
        setErr(j?.error ?? `检索失败（${r.status}）`);
        return;
      }
      setTraces(j.traces ?? []);
    } catch {
      setErr("检索失败（网络异常）");
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="rounded-2xl border border-[var(--color-duo-swan)] bg-white p-6" data-testid="error-trace-lookup">
      <h2 className="text-sm font-bold text-[var(--color-duo-eel)]">错误短码排查</h2>
      <p className="mt-1 text-xs leading-5 text-[var(--color-duo-wolf)]">
        用户报错页的 REF 短码在此精确检索无个人信息的技术诊断记录。
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <input
          aria-label="错误追踪码"
          data-testid="error-trace-input"
          value={refInput}
          onChange={(e) => setRefInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void onSearch();
          }}
          placeholder="REF-XXXXXXXX"
          className="min-h-[44px] w-52 rounded-2xl border border-[var(--color-duo-swan)] px-3 text-sm font-bold tracking-widest uppercase outline-none focus:border-[var(--color-duo-blue)]"
        />
        <button
          type="button"
          data-testid="error-trace-search-btn"
          disabled={busy || !refInput.trim()}
          onClick={() => void onSearch()}
          className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full bg-[var(--color-duo-blue-ink)] px-4 text-sm font-bold text-white disabled:opacity-50"
        >
          <Search className="size-4" aria-hidden="true" />
          {busy ? "检索中…" : "查询"}
        </button>
      </div>
      {err && (
        <p className="mt-3 rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-700" role="alert" data-testid="error-trace-err">
          {err}
        </p>
      )}
      {traces !== null && traces.length === 0 && !err && (
        <p className="mt-3 text-sm text-[var(--color-duo-wolf)]" data-testid="error-trace-empty">
          未找到该短码的诊断记录（可能尚未上报或短码有误）。
        </p>
      )}
      {traces !== null && traces.length > 0 && (
        <ul className="mt-3 space-y-2" data-testid="error-trace-list">
          {traces.map((t, i) => (
            <li key={t.id ?? i} className="rounded-xl bg-[var(--color-duo-polar)] px-3 py-2 text-xs leading-5 text-[var(--color-duo-eel)]">
              <span className="font-bold">{t.ref}</span> · {t.kind} · 来源 {t.source} · 路由 {t.route}
              {t.digest ? ` · digest ${t.digest}` : ""} · {t.at ?? ""}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
