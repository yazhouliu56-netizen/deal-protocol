"use client";

/**
 * 错误短追踪码面板（第 5 刀）：挂在根/admin/global-error 三处错误边界内。
 * - 自动生成 REF-XXXXXXXX 并展示，一键复制；引导用户「将此短码发给 AI 助手即可定位」；
 * - 静默 keepalive 上报至 /api/telemetry/client-error：载荷经 trace-code 收口（零 PII、不传原文），
 *   上报失败不阻断错误展示；
 * - global-error 下全局样式不可用 → plain 模式全内联样式。
 */
import { useEffect, useRef, useState } from "react";
import {
  generateTraceCode,
  sanitizeClientErrorInput,
  type ClientErrorSource,
} from "@/base/observability/trace-code";

const reportedCodes = new Set<string>();

export default function TraceCodePanel(props: {
  source: ClientErrorSource;
  digest?: string | null;
  errorName?: string | null;
  plain?: boolean;
}) {
  const [refCode] = useState(() => generateTraceCode());
  const [copied, setCopied] = useState(false);
  const reportedRef = useRef(false);

  useEffect(() => {
    if (reportedRef.current) return;
    reportedRef.current = true;
    if (reportedCodes.has(refCode)) return;
    reportedCodes.add(refCode);
    const payload = sanitizeClientErrorInput({
      ref: refCode,
      route: typeof window !== "undefined" ? window.location.pathname : "/",
      digest: props.digest ?? undefined,
      kind: props.errorName ?? undefined,
      source: props.source,
    });
    if (!payload) return;
    void fetch("/api/telemetry/client-error", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
      keepalive: true,
    }).catch(() => {});
  }, [refCode, props.digest, props.errorName, props.source]);

  const onCopy = async () => {
    try {
      await navigator.clipboard.writeText(refCode);
      setCopied(true);
    } catch {
      /* 剪贴板不可用时用户可长按选中短码手动复制 */
    }
  };

  if (props.plain) {
    return (
      <div style={{ border: "1px solid #e5e5e5", borderRadius: 16, padding: "12px 16px", margin: "0 0 16px", textAlign: "center" }}>
        <p style={{ margin: "0 0 4px", fontSize: 12, color: "#767676" }}>把这个短码发给 AI 助手即可定位问题</p>
        <p style={{ margin: "0 0 8px", fontSize: 20, fontWeight: 800, letterSpacing: 2, color: "#1a1a1a" }}>{refCode}</p>
        <button
          type="button"
          onClick={() => void onCopy()}
          data-testid="trace-code-copy"
          style={{ background: "#f0f0f0", border: "1px solid #d9d9d9", borderRadius: 999, padding: "6px 14px", fontSize: 13, fontWeight: 700, color: "#1a1a1a", cursor: "pointer" }}
        >
          {copied ? "已复制" : "复制短码"}
        </button>
      </div>
    );
  }

  return (
    <div
      className="w-full rounded-2xl border border-[var(--color-duo-swan)] bg-[var(--color-duo-polar)] px-4 py-3 text-center"
      data-testid="trace-code-panel"
    >
      <p className="text-xs font-bold text-[var(--color-duo-wolf)]">把这个短码发给 AI 助手即可定位问题</p>
      <p className="mt-1 text-xl font-extrabold tracking-[0.2em] text-[var(--color-duo-eel)]" data-testid="trace-code-value">
        {refCode}
      </p>
      <button
        type="button"
        onClick={() => void onCopy()}
        data-testid="trace-code-copy"
        className="mt-2 inline-flex min-h-[44px] items-center rounded-full bg-[var(--color-duo-eel)] px-4 text-sm font-bold text-white"
      >
        {copied ? "已复制" : "复制短码"}
      </button>
      <p className="mt-1.5 text-[10px] leading-4 text-[var(--color-duo-hare)]">
        已自动静默上报无个人信息的技术诊断（不含姓名、手机号与页面内容）
      </p>
    </div>
  );
}
