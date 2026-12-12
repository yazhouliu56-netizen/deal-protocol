"use client";

import React, { useEffect, useState, useCallback } from "react";
import { getBrowserSupabase } from "@/lib/supabase-browser";
import Link from "next/link";

interface AdminStats {
  active_count: number;
  completed_count: number;
  anomaly_count: number;
  todayNewDemands?: number;
  activeContracts?: number;
  escrowAmount?: number;
  pendingCertReviews?: number;
  pendingWithdrawals?: number;
  pendingDisputes?: number;
  complianceHits24h?: number;
}

export default function DashboardClient() {
  const [stats, setStats] = useState<AdminStats>({ active_count: 0, completed_count: 0, anomaly_count: 0 });
  const [loadErr, setLoadErr] = useState("");
  const [anomalies, setAnomalies] = useState<Record<string, unknown>[]>([]);

  const fetchDashboardData = useCallback(async () => {
    // 13A：统计口径与 /admin 根概览共用 /api/admin/stats；失败显式报错，不再吞错伪装成 0。
    try {
      const res = await fetch("/api/admin/stats");
      const j = (await res.json().catch(() => null)) as (AdminStats & { error?: string }) | null;
      if (!res.ok || !j) {
        setLoadErr(j?.error ?? `统计加载失败（${res.status}）`);
      } else {
        setLoadErr("");
        setStats({
          active_count: j.active_count ?? 0,
          completed_count: j.completed_count ?? 0,
          anomaly_count: j.anomaly_count ?? 0,
          todayNewDemands: j.todayNewDemands ?? 0,
          activeContracts: j.activeContracts ?? 0,
          escrowAmount: j.escrowAmount ?? 0,
          pendingCertReviews: j.pendingCertReviews ?? 0,
          pendingWithdrawals: j.pendingWithdrawals ?? 0,
          pendingDisputes: j.pendingDisputes ?? 0,
          complianceHits24h: j.complianceHits24h ?? 0,
        });
      }
    } catch {
      setLoadErr("统计加载失败（网络异常）");
    }

    const supabase = getBrowserSupabase();
    if (!supabase) return;

    const { data: anomalyList } = await supabase
      .from("demands")
      .select("*")
      .eq("status", "STARTED")
      .lt("updated_at", new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString());

    setAnomalies(anomalyList ?? []);
  }, []);

  useEffect(() => {
    const init = async () => { await fetchDashboardData(); };
    void init();
    const supabase = getBrowserSupabase();
    if (!supabase) return;
    const channel = supabase
      .channel("admin_stats")
      .on("postgres_changes", { event: "*", schema: "public", table: "demands" }, fetchDashboardData)
      .subscribe();
    return () => { void supabase.removeChannel(channel); };
  }, [fetchDashboardData]);

  return (
    <div>
      <h1 className="text-3xl font-black mb-2 text-[var(--color-duo-eel)]">运营驾驶舱</h1>
      <p className="mb-6 text-sm text-[var(--color-duo-wolf)]">
        今日新增需求 {stats.todayNewDemands ?? 0} · 进行中合同 {stats.activeContracts ?? 0}（担保 ¥{(stats.escrowAmount ?? 0).toFixed(2)}）
      </p>

      {loadErr && (
        <p className="mb-6 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700" role="alert">
          {loadErr}
        </p>
      )}

      <div className="grid grid-cols-2 gap-6 mb-6 lg:grid-cols-4">
        <StatCard color="text-[var(--color-duo-blue-ink)]" label="在途需求" value={stats.active_count} />
        <StatCard color="text-[var(--color-duo-green-ink)]" label="已结算合同" value={stats.completed_count} />
        <StatCard color="text-red-600" label="异常滞留" value={stats.anomaly_count} />
        <StatCard color="text-amber-600" label="待审证照" value={stats.pendingCertReviews ?? 0} />
        <StatCard color="text-amber-600" label="待审提现" value={stats.pendingWithdrawals ?? 0} />
        <StatCard color="text-rose-600" label="待裁争议" value={stats.pendingDisputes ?? 0} />
        <StatCard color="text-purple-600" label="24h 合规命中" value={stats.complianceHits24h ?? 0} />
        <Link href="/admin/compliance" className="flex items-center justify-center rounded-2xl border border-dashed border-[var(--color-duo-blue)] bg-white p-6 text-sm font-bold text-[var(--color-duo-blue-ink)] shadow-sm">
          查看合规审计 →
        </Link>
      </div>

      {anomalies.length > 0 && (
        <div className="bg-white p-6 rounded-2xl shadow-sm border border-red-100">
          <h2 className="text-red-600 font-bold mb-4">⚠️ 异常滞留工单 (2小时未更新)</h2>
          <div className="space-y-3">
            {anomalies.map((item) => (
              <div key={item.id as string} className="flex justify-between items-center text-sm p-4 bg-red-50 rounded-xl border border-red-100">
                <span className="font-mono text-zinc-600">ID: {(item.id as string).slice(0, 8)}...</span>
                <span className="text-zinc-400">最后更新: {new Date(item.updated_at as string).toLocaleTimeString()}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function StatCard({ label, value, color }: { label: string; value: number; color: string }) {
  return (
    <div className="bg-white p-6 rounded-2xl shadow-sm border border-[var(--color-duo-swan)]">
      <p className="text-[var(--color-duo-wolf)] text-sm font-medium">{label}</p>
      <p className={`text-5xl font-black ${color} mt-2`}>{value}</p>
    </div>
  );
}
