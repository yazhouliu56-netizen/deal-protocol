import { EyeOff, Lock, Route, ShieldCheck } from "lucide-react";

/**
 * 批17A 首页首屏信任条（纯外显，文案与现行规则逐项对齐）：
 * 只说系统真做到的事——实名 AES 加密落库、全款托管担保（非平台承保/赔付）、
 * 结案 24h 门牌脱敏、线下履约行程守护（纯线上单不适用）。禁用「平台担保/先行赔付」歧义表述。
 */
const ITEMS = [
  { icon: Lock, text: "实名 AES 加密" },
  { icon: ShieldCheck, text: "全款托管担保" },
  { icon: EyeOff, text: "结案 24h 自动隐门牌" },
  { icon: Route, text: "线下履约行程守护" },
] as const;

export default function HomeTrustBar() {
  return (
    <div
      data-testid="home-trust-bar"
      className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-1.5 rounded-2xl border border-[var(--color-duo-swan)] bg-white px-4 py-2.5 shadow-sm"
      role="note"
      aria-label="平台安全承诺"
    >
      {ITEMS.map((it) => (
        <span key={it.text} className="inline-flex items-center gap-1.5 text-xs font-bold text-[var(--color-duo-eel)] sm:text-sm">
          <it.icon className="size-4 shrink-0 text-[var(--color-duo-blue-ink)]" aria-hidden="true" />
          {it.text}
        </span>
      ))}
    </div>
  );
}
