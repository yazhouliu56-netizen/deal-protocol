"use client";

/**
 * 批14 分享二维码海报（正式激活 qrcode 依赖）：生成高清二维码弹窗 + 一键复制链接。
 * URL 由调用方组装（公开页 /u/[id]?ref=<邀请人id>，仅公开 DTO 链路，绝不含 PII）；
 * 二维码动态 import 按需加载，不进首屏包体；ModalShell 统一外壳。
 */
import { useEffect, useState } from "react";
import { QrCode, Copy, Check } from "lucide-react";
import { ModalShell } from "./ModalShell";

export default function ShareQrPoster(props: {
  url: string;
  title: string;
  subtitle?: string;
  buttonLabel?: string;
  testId?: string;
}) {
  const { url, title, subtitle, buttonLabel = "生成接单名片海报", testId = "share-qr-btn" } = props;
  const [open, setOpen] = useState(false);
  const [qr, setQr] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!open || qr) return;
    let cancelled = false;
    void import("qrcode")
      .then((m) => m.default.toDataURL(url, { width: 640, margin: 2, errorCorrectionLevel: "M" }))
      .then((dataUrl) => {
        if (!cancelled) setQr(dataUrl);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [open, qr, url]);

  const copyUrl = async () => {
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = url;
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand("copy");
      } catch {
        /* 复制失败保留手动长按路径 */
      }
      ta.remove();
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <>
      <button
        type="button"
        data-testid={testId}
        onClick={() => setOpen(true)}
        className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full bg-[var(--color-duo-blue-mist)] px-4 text-sm font-bold text-[var(--color-duo-blue-ink)] shadow-sm active:scale-[0.98]"
      >
        <QrCode className="size-4" aria-hidden="true" />
        {buttonLabel}
      </button>
      <ModalShell open={open} onClose={() => setOpen(false)} label="分享海报" testId="share-qr-modal" panelClassName="max-w-sm p-5">
        <div className="flex flex-col items-center text-center">
          <p className="text-base font-bold text-[var(--color-duo-eel)]">{title}</p>
          {subtitle && <p className="mt-1 text-sm leading-6 text-[var(--color-duo-wolf)]">{subtitle}</p>}
          {qr ? (
            // eslint-disable-next-line @next/next/no-img-element -- dataURL 二维码无需优化管线
            <img src={qr} alt="接单名片二维码" data-testid="share-qr-img" className="mt-4 size-56 rounded-2xl border border-[var(--color-duo-swan)]" />
          ) : (
            <p className="mt-6 text-sm text-[var(--color-duo-wolf)]" data-testid="share-qr-loading">二维码生成中…</p>
          )}
          <p className="mt-3 break-all text-xs leading-5 text-[var(--color-duo-hare)]">{url}</p>
          <button
            type="button"
            data-testid="share-copy-btn"
            onClick={() => void copyUrl()}
            className="mt-4 inline-flex min-h-[44px] items-center gap-1.5 rounded-full bg-[var(--color-duo-green)] px-5 text-sm font-bold text-neutral-900 shadow-sm active:scale-[0.98]"
          >
            {copied ? <Check className="size-4" aria-hidden="true" /> : <Copy className="size-4" aria-hidden="true" />}
            {copied ? "已复制，去粘贴分享吧" : "复制分享链接"}
          </button>
          <p className="mt-2 text-[11px] leading-4 text-[var(--color-duo-hare)]">扫码打开的是脱敏公开名片，不含任何联系方式。</p>
        </div>
      </ModalShell>
    </>
  );
}
