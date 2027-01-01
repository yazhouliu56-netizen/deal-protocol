"use client";

/**
 * 第2-3B刀 《电子无犯罪记录证明》自助 AI 核验卡（技能中心）：
 * GET 预读核验态与最近尝试；选图后经服务端防伪+视觉核验，五条件全过才显示已通过徽标。
 * 防连点（busyRef）、无 window.alert、零 Emoji/禁词；不回显真名与原图内容。
 */
import { useEffect, useRef, useState } from "react";
import { FileCheck2, ShieldCheck } from "lucide-react";

const API_PATH = "/api/provider/police-clearance";
const MAX_FILE_BYTES = 8 * 1024 * 1024;

interface LastAttempt { status: string; reasons: string[] }

export default function PoliceClearanceCard() {
  const [verified, setVerified] = useState(false);
  const [expiresAt, setExpiresAt] = useState<string | null>(null);
  const [lastAttempt, setLastAttempt] = useState<LastAttempt | null>(null);
  const [imageDataUrl, setImageDataUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<{ passed: boolean; reasons: string[] } | null>(null);
  const busyRef = useRef(false);

  useEffect(() => {
    let cancelled = false;
    void fetch(API_PATH)
      .then(async (r) => ({ ok: r.ok, j: (await r.json().catch(() => ({}))) as Record<string, unknown> }))
      .then(({ ok, j }) => {
        if (cancelled || !ok) return;
        setVerified(j.verified === true);
        setExpiresAt(typeof j.expiresAt === "string" ? j.expiresAt : typeof j.expires_at === "string" ? j.expires_at : null);
        const la = j.lastAttempt as LastAttempt | null | undefined;
        if (la && typeof la.status === "string") {
          setLastAttempt({ status: la.status, reasons: Array.isArray(la.reasons) ? la.reasons.filter((v): v is string => typeof v === "string") : [] });
        }
      })
      .catch(() => { /* 预读失败按未核验展示，主链不受影响 */ });
    return () => { cancelled = true; };
  }, []);

  const onPickFile = (file: File | null) => {
    setError(""); setResult(null);
    if (!file) return;
    if (file.size > MAX_FILE_BYTES) { setError("图片过大，请压缩后重新上传（8MB 以内）。"); return; }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") setImageDataUrl(reader.result);
      else setError("图片读取失败，请重新选择。");
    };
    reader.onerror = () => setError("图片读取失败，请重新选择。");
    reader.readAsDataURL(file);
  };

  const submit = async () => {
    if (busyRef.current) return;
    if (!imageDataUrl) { setError("请先选择官方电子无犯罪记录证明截图。"); return; }
    busyRef.current = true; setBusy(true); setError("");
    try {
      const res = await fetch(API_PATH, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ imageDataUrl }),
      });
      const j = (await res.json().catch(() => ({}))) as { status?: string; verified?: boolean; expiresAt?: string | null; expires_at?: string | null; reasons?: string[]; error?: string };
      if (j.status === "verified" && j.verified === true) {
        setVerified(true);
        setExpiresAt(j.expiresAt ?? j.expires_at ?? null);
        setLastAttempt(null);
        setResult({ passed: true, reasons: [] });
      } else if (j.status === "pending_review") {
        setResult({ passed: false, reasons: Array.isArray(j.reasons) && j.reasons.length > 0 ? j.reasons : ["未能通过核验，请重新上传清晰截图或转平台复核。"] });
      } else {
        setError(j.error ?? "核验失败，请稍后再试。");
      }
    } catch { setError("网络异常，核验未完成，请重试。"); }
    finally { busyRef.current = false; setBusy(false); }
  };

  const badgeText = verified
    ? `已 AI 核验通过${expiresAt ? ` · 有效期至 ${new Date(Date.parse(expiresAt)).toLocaleDateString("zh-CN")}` : ""}`
    : lastAttempt?.status === "pending_review" ? "待复核" : "未核验";

  return (
    <section className="rounded-3xl border border-[var(--color-duo-swan)] bg-white p-5 shadow-sm" data-testid="police-clearance-card">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="flex items-center gap-2 text-lg font-bold text-[var(--color-duo-eel)]">
          <FileCheck2 className="size-5 text-[var(--color-duo-blue-ink)]" aria-hidden="true" /> 电子无犯罪记录证明（AI 核验）
        </h2>
        <span
          data-testid="police-clearance-badge"
          className={`inline-flex min-h-[28px] items-center rounded-full px-2.5 text-xs font-bold ${verified ? "bg-emerald-100 text-emerald-900" : "bg-neutral-100 text-[var(--color-duo-wolf)]"}`}
        >
          <ShieldCheck className="mr-1 size-4" aria-hidden="true" />{badgeText}
        </span>
      </div>
      <p className="mt-1 text-sm leading-6 text-[var(--color-duo-wolf)]">
        上传官方电子无犯罪记录证明截图，系统将核验公章、姓名、有效期与图片真实性；通过后在技能中心展示核验徽标，未通过会提示原因供重传或平台复核。
      </p>
      {lastAttempt?.status === "pending_review" && lastAttempt.reasons.length > 0 && (
        <ul className="mt-2 space-y-1 text-sm leading-6 text-[var(--color-duo-wolf)]" data-testid="police-clearance-last-attempt">
          {lastAttempt.reasons.map((r) => <li key={r}>待复核原因：{r}</li>)}
        </ul>
      )}
      <div className="mt-3">
        <label className="text-sm font-medium text-[var(--color-duo-wolf)]" htmlFor="police-clearance-file">选择证明截图（png / jpg / webp，8MB 以内）</label>
        <input
          id="police-clearance-file" type="file" accept="image/png,image/jpeg,image/webp"
          onChange={(e) => onPickFile(e.target.files?.[0] ?? null)}
          className="mt-1 block w-full rounded-xl border border-[var(--color-duo-swan)] px-3 py-2 text-base focus:border-[var(--color-duo-blue)] focus:outline-none"
          data-testid="police-clearance-file"
        />
        {imageDataUrl && <p className="mt-1 text-xs text-[var(--color-duo-wolf)]">已选择截图，可点击下方按钮开始核验。</p>}
        {error && <p className="mt-2 text-sm text-red-700" role="alert">{error}</p>}
        <button
          type="button" onClick={() => void submit()} disabled={busy}
          className="mt-2 inline-flex min-h-[44px] items-center rounded-full bg-[var(--color-duo-green)] px-4 py-1.5 text-base font-bold text-neutral-900 disabled:opacity-50"
          data-testid="police-clearance-submit"
        >
          {busy ? "核验中…" : "上传并核验"}
        </button>
      </div>
      {result && (
        <div className="mt-3" data-testid="police-clearance-result">
          <p className={`text-base font-bold ${result.passed ? "text-[var(--color-duo-green-ink)]" : "text-red-700"}`}>
            {result.passed ? "核验通过，徽标已点亮。" : "待复核：本次未能自动通过，请按原因重传或等待平台复核。"}
          </p>
          {result.reasons.length > 0 && (
            <ul className="mt-1.5 space-y-1 text-sm leading-6 text-[var(--color-duo-wolf)]">
              {result.reasons.map((r) => <li key={r}>{r}</li>)}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
