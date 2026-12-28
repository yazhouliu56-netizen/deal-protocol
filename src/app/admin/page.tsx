"use client";

import { useState, useEffect } from "react";
import { useSession } from "@/components/SessionProvider";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { useCountUp } from "@/lib/use-count-up";
import {
  FileText, ShieldAlert, Scale, Settings, Gavel, Wallet, Clock, Sparkles, type LucideIcon,
} from "lucide-react";
import { isAdminProfile } from "@/lib/role";
import ErrorTraceLookup from "@/components/admin/ErrorTraceLookup";

interface UnifiedStats {
  todayNewDemands: number;
  activeContracts: number;
  completed_count: number;
  escrowAmount: number;
  pendingCertReviews: number;
  pendingWithdrawals: number;
  pendingDisputes: number;
  complianceHits24h: number;
  anomaly_count: number;
}

function StatCard({ title, value, desc, href, icon: Icon, accent }: { title: string; value: number; desc: string; href: string; icon: LucideIcon; accent: string }) {
  const count = useCountUp(value);
  return (
    <Link href={href}>
      <div className="group rounded-2xl border border-[var(--color-duo-swan)] bg-white p-6 transition-all duration-200 hover:shadow-md hover:-translate-y-0.5">
        <div className="flex items-center justify-between mb-3">
          <div className={cn("flex h-10 w-10 items-center justify-center rounded-xl", accent)}>
            <Icon className="size-5 text-white" />
          </div>
          <Badge variant="outline" className="border-[var(--color-duo-swan)] text-xs">{desc}</Badge>
        </div>
        <p className="text-3xl font-black text-[var(--color-duo-eel)] tabular-nums">{count}</p>
        <p className="mt-1 text-xs text-[var(--color-duo-wolf)]">{title}</p>
      </div>
    </Link>
  );
}

export default function AdminOverviewPage() {
  const { user: session } = useSession();
  const [stats, setStats] = useState<UnifiedStats | null>(null);
  const [loadErr, setLoadErr] = useState("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!session) return;
    if (!isAdminProfile(session)) {
      queueMicrotask(() => {
        setLoadErr("当前账号无管理后台权限，统计数据不可见。");
        setLoading(false);
      });
      return;
    }
    (async () => {
      try {
        const res = await fetch("/api/admin/stats");
        const j = (await res.json().catch(() => null)) as (UnifiedStats & { error?: string }) | null;
        if (!res.ok || !j) {
          setLoadErr(j?.error ?? `统计加载失败（${res.status}）`);
          return;
        }
        setStats(j);
      } catch {
        setLoadErr("统计加载失败（网络异常）");
      } finally {
        setLoading(false);
      }
    })();
  }, [session]);

  const cards = [
    { title: "今日新增需求", value: stats?.todayNewDemands ?? 0, desc: "今日", href: "/admin/dashboard", icon: FileText, accent: "bg-[var(--color-duo-blue)]" },
    { title: "进行中合同（担保 ¥" + (stats ? stats.escrowAmount.toFixed(0) : "0") + "）", value: stats?.activeContracts ?? 0, desc: "托管中", href: "/admin/disputes", icon: Clock, accent: "bg-[var(--color-duo-green)]" },
    { title: "累计已结算合同", value: stats?.completed_count ?? 0, desc: "终局", href: "/admin/dashboard", icon: FileText, accent: "bg-[var(--color-duo-eel)]" },
    { title: "待审高敏证照", value: stats?.pendingCertReviews ?? 0, desc: "待处理", href: "/admin/review", icon: Gavel, accent: "bg-amber-500" },
    { title: "待审提现", value: stats?.pendingWithdrawals ?? 0, desc: "待处理", href: "/admin/withdrawals", icon: Wallet, accent: "bg-[var(--color-duo-blue)]" },
    { title: "待裁争议", value: stats?.pendingDisputes ?? 0, desc: "待处理", href: "/admin/disputes", icon: Scale, accent: "bg-rose-500" },
    { title: "24h 合规命中", value: stats?.complianceHits24h ?? 0, desc: "审计", href: "/admin/compliance", icon: ShieldAlert, accent: "bg-purple-500" },
    { title: "滞留异常工单", value: stats?.anomaly_count ?? 0, desc: "超 2h", href: "/admin/dashboard", icon: FileText, accent: "bg-orange-500" },
  ];

  if (loading) {
    return (
      <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-4">
        {[...Array(4)].map((_, i) => (
          <div key={i} className="animate-pulse rounded-2xl border border-[var(--color-duo-swan)] bg-white p-6">
            <div className="mb-3 h-10 w-10 rounded-xl bg-[var(--color-duo-swan)]" />
            <div className="h-8 w-20 rounded bg-[var(--color-duo-swan)]" />
            <div className="mt-2 h-4 w-24 rounded bg-[var(--color-duo-swan)]" />
          </div>
        ))}
      </div>
    );
  }

  return (
    <div>
      <div className="mb-8">
        <h1 className="text-3xl font-bold tracking-tight text-[var(--color-duo-eel)]">管理后台</h1>
        <p className="mt-2 text-sm text-[var(--color-duo-wolf)]">平台运营概览与快捷操作（数据来自统一统计接口，失败时如实报错不再伪装为 0）</p>
      </div>

      {loadErr && (
        <p className="mb-6 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700" role="alert">
          {loadErr}
        </p>
      )}

      <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-4">
        {cards.map((card) => <StatCard key={card.title} {...card} />)}
      </div>

      <div className="mt-8">
        <ErrorTraceLookup />
      </div>

      <div className="mt-8 grid gap-6 lg:grid-cols-2">
        <div className="rounded-2xl border border-[var(--color-duo-swan)] bg-white p-6">
          <h2 className="mb-4 text-sm font-bold text-[var(--color-duo-eel)]">快捷入口</h2>
          <div className="space-y-2">
            {[
              { href: "/admin/review", icon: Gavel, label: "技能证照审核", desc: "高敏技能预审与证照开通/驳回" },
              { href: "/admin/withdrawals", icon: Wallet, label: "提现审核", desc: "服务方提现申请终审放款" },
              { href: "/admin/disputes", icon: Scale, label: "争议终裁", desc: "合同争议队列与比例裁决" },
              { href: "/admin/compliance", icon: ShieldAlert, label: "合规审计", desc: "三级合规命中与地区策略配置" },
              { href: "/admin/complaints", icon: ShieldAlert, label: "举报处理", desc: "查看证据链并作出处理决定" },
              { href: "/admin/config", icon: Settings, label: "协议与风控配置", desc: "佣金、信用等级、规则设置" },
            ].map((item) => (
              <Link key={item.href} href={item.href}>
                <div className="flex items-center gap-3 rounded-xl border border-[var(--color-duo-polar)] px-4 py-3 transition-all hover:border-[var(--color-duo-blue)]/40 hover:bg-[var(--color-duo-blue)]/10">
                  <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[var(--color-duo-blue)]/10">
                    <item.icon className="size-4 text-[var(--color-duo-blue-ink)]" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium text-[var(--color-duo-eel)]">{item.label}</p>
                    <p className="text-xs text-[var(--color-duo-wolf)]">{item.desc}</p>
                  </div>
                  <span className="text-xs text-[var(--color-duo-hare)]">→</span>
                </div>
              </Link>
            ))}
          </div>
        </div>
        <div className="rounded-2xl border border-[var(--color-duo-swan)] bg-white p-6">
          <h2 className="mb-4 flex items-center gap-2 text-sm font-bold text-[var(--color-duo-eel)]">
            <Sparkles className="size-4 text-[var(--color-duo-blue)]" /> 今日待办速览
          </h2>
          <ul className="space-y-2 text-sm text-[var(--color-duo-wolf)]">
            <li>待审证照 <b className="text-[var(--color-duo-eel)]">{stats?.pendingCertReviews ?? "—"}</b> 件 · 去 <Link className="text-[var(--color-duo-blue-ink)] underline" href="/admin/review">技能证照审核</Link></li>
            <li>待审提现 <b className="text-[var(--color-duo-eel)]">{stats?.pendingWithdrawals ?? "—"}</b> 笔 · 去 <Link className="text-[var(--color-duo-blue-ink)] underline" href="/admin/withdrawals">提现审核</Link></li>
            <li>待裁争议 <b className="text-[var(--color-duo-eel)]">{stats?.pendingDisputes ?? "—"}</b> 件 · 去 <Link className="text-[var(--color-duo-blue-ink)] underline" href="/admin/disputes">争议终裁</Link></li>
            <li>24 小时合规命中 <b className="text-[var(--color-duo-eel)]">{stats?.complianceHits24h ?? "—"}</b> 次 · 去 <Link className="text-[var(--color-duo-blue-ink)] underline" href="/admin/compliance">合规审计</Link></li>
          </ul>
        </div>
      </div>
    </div>
  );
}
