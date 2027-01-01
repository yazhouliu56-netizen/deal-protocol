"use client";

/**
 * 第2-1B刀《今日安心简报》展示卡（只读）：
 * 展示服务方口述小结整理后的温暖大白话正文、居家跌倒隐患随手查标签、时间与凭证计数；
 * 家属视图同卡复用——只显脱敏文本，绝不展示私密照片原图、聊天或精确门牌。
 */
import { Mail, ShieldCheck, TriangleAlert } from "lucide-react";

export interface SafetyBriefingData {
  polishedText: string;
  summaryText?: string;
  fallRisks: string[];
  createdAt: string | null;
  aiPolished: boolean;
  proofCount: number;
}

/** 居家跌倒隐患随手查枚举（与 briefing 路由白名单同口径，共5项）。 */
export const FALL_RISK_OPTIONS = [
  "浴室缺少防滑垫",
  "客厅电线绊脚",
  "过道夜间照明偏暗",
  "地毯门槛易滑",
  "暂未发现明显隐患",
] as const;

function formatTime(iso: string | null | undefined): string {
  if (!iso) return "";
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return iso;
  return new Date(t).toLocaleString("zh-CN", { hour12: false });
}

export default function SafetyBriefingCard({ briefing }: { briefing: SafetyBriefingData | null | undefined }) {
  if (!briefing?.polishedText) return null;

  return (
    <section className="rounded-2xl border border-[var(--color-duo-blue)] bg-[var(--color-duo-blue-mist)] p-4" data-testid="safety-briefing-card">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="flex items-center gap-1.5 text-sm font-bold text-[var(--color-duo-blue-ink)]">
          <Mail className="size-4" aria-hidden="true" /> 今日安心简报
        </p>
        <span className="rounded-full bg-white px-2 py-0.5 text-[11px] font-medium text-[var(--color-duo-blue-ink)]" data-testid="safety-briefing-source">
          {briefing.aiPolished ? "AI 润色整理" : "原文直出"}
        </span>
      </div>
      <p className="mt-2 text-sm leading-6 text-[var(--color-duo-blue-ink)]">{briefing.polishedText}</p>
      {briefing.fallRisks.length > 0 && (
        <div className="mt-3">
          <p className="flex items-center gap-1.5 text-sm font-bold text-amber-800">
            <TriangleAlert className="size-4" aria-hidden="true" /> 居家跌倒隐患随手查
          </p>
          <ul className="mt-1.5 flex flex-wrap gap-1.5">
            {briefing.fallRisks.map((r) => (
              <li key={r} className="rounded-full bg-amber-100 px-2.5 py-1 text-xs font-medium text-amber-900">{r}</li>
            ))}
          </ul>
          <p className="mt-1.5 text-xs leading-5 text-amber-900">
            以上为服务人员现场随手观察到的居家小提示，建议家属帮忙一起调整布置、留意脚下安全。
          </p>
        </div>
      )}
      <p className="mt-3 flex items-center gap-1.5 text-xs text-[var(--color-duo-blue-ink)]">
        <ShieldCheck className="size-3.5" aria-hidden="true" />
        {briefing.createdAt ? `${formatTime(briefing.createdAt)} · ` : ""}现场凭证 {briefing.proofCount} 张 · 简报仅同步脱敏文本，不含私密照片
      </p>
    </section>
  );
}
