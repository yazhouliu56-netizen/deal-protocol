"use client";

/**
 * 家庭空间房间（第 4 切片）：本人真实省心战绩名片、家庭组信息与邀请码、
 * 同家庭协同合同（可内联打开跨代安全视图或直达合同页）、协办空间链接控制区。
 * 公开链接只下发脱敏快照；本面板为登录私密面，可展示邀请码与合同直达。
 */
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Copy, ExternalLink, Link2, ShieldCheck, Trash2, Users } from "lucide-react";
import FamilyContractSafeView, { type FamilyViewData } from "@/components/workspace/FamilyContractSafeView";
import type { ConciergeSharedSpaceLite, PrivateSpaceWorkspace } from "@/lib/concierge/types";

const TRANSITION = "all 300ms cubic-bezier(0.16, 1, 0.3, 1)" as const;
const ROLE_LABEL: Record<string, string> = { payer_admin: "户主/代付人", elder_member: "长辈成员", co_manager: "共同管理员" };
const FUND_LABEL: Record<string, string> = {
  PENDING_HELD: "待托管确认", HELD: "履约进行中", COMPLETED: "已完成待评价", SATISFACTION_HELD: "已完成待评价", SETTLED: "已结案",
};

export interface ConciergeSpacesPanelProps {
  userId: string | null;
  sessionLoading?: boolean;
}

const toggleCls = (on: boolean) =>
  `inline-flex min-h-[36px] items-center gap-1 rounded-full border px-3 text-xs font-bold ${on ? "border-[var(--color-duo-green)] bg-[var(--color-duo-green-light)] text-[var(--color-duo-green-ink)]" : "border-[var(--color-duo-swan)] bg-white text-[var(--color-duo-wolf)]"}`;
const btnPrimary = "inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-2xl bg-[var(--color-duo-green)] px-4 text-sm font-black text-[var(--color-duo-eel)] disabled:opacity-40";
const btnGhost = "inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-2xl border border-[var(--color-duo-swan)] bg-white px-3.5 text-sm font-bold text-[var(--color-duo-blue-ink)] disabled:opacity-40";

export default function ConciergeSpacesPanel({ userId, sessionLoading = false }: ConciergeSpacesPanelProps) {
  const [ws, setWs] = useState<PrivateSpaceWorkspace | null>(null);
  const [loading, setLoading] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [busy, setBusy] = useState(false);
  const [titleDraft, setTitleDraft] = useState("我们家的生活协办空间");
  const [incGoals, setIncGoals] = useState(true);
  const [incProgress, setIncProgress] = useState(true);
  const [incStats, setIncStats] = useState(true);
  const [expanded, setExpanded] = useState<{ contractId: string; view: FamilyViewData | null } | null>(null);

  const load = useCallback(async () => {
    if (!userId) return;
    setLoading(true);
    try {
      const res = await fetch("/api/concierge/spaces", { cache: "no-store" });
      const j = (await res.json().catch(() => null)) as { workspace?: PrivateSpaceWorkspace } | null;
      if (j?.workspace) setWs(j.workspace);
    } catch { /* 拉取失败保留上次内容 */ } finally { setLoading(false); }
  }, [userId]);

  useEffect(() => {
    if (!userId) return;
    const t = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(t);
  }, [load, userId]);

  const current: ConciergeSharedSpaceLite | null = ws?.spaces.find((s) => s.status === "active") ?? null;
  const shareUrl = current && typeof window !== "undefined" ? `${window.location.origin}/spaces/${current.shareToken}` : "";

  const copyText = async (text: string, done: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setFeedback(done);
    } catch {
      setFeedback(text);
    }
  };

  const patchToggles = async (patch: { includeUpcomingGoals?: boolean; includeActiveProgress?: boolean; includeImpactStats?: boolean }) => {
    if (!current) return;
    setBusy(true);
    try {
      const res = await fetch("/api/concierge/spaces", {
        method: "PATCH", headers: { "content-type": "application/json" },
        body: JSON.stringify({ spaceId: current.id, ...patch }),
      });
      const j = (await res.json().catch(() => ({}))) as { space?: ConciergeSharedSpaceLite; error?: string };
      if (!res.ok) setFeedback(`没改好：${j.error || "请稍后再试"}`);
      else if (j.space) setWs((prev) => (prev ? { ...prev, spaces: prev.spaces.map((s) => (s.id === j.space?.id ? (j.space as ConciergeSharedSpaceLite) : s)) } : prev));
    } catch { setFeedback("网络不太顺畅，请稍后再试。"); } finally { setBusy(false); }
  };

  const toggle = (key: "goals" | "progress" | "stats", value: boolean) => {
    if (key === "goals") { setIncGoals(value); void patchToggles({ includeUpcomingGoals: value }); }
    if (key === "progress") { setIncProgress(value); void patchToggles({ includeActiveProgress: value }); }
    if (key === "stats") { setIncStats(value); void patchToggles({ includeImpactStats: value }); }
  };

  const generate = async () => {
    if (busy) return;
    setBusy(true);
    setFeedback("");
    try {
      const res = await fetch("/api/concierge/spaces", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({
          title: titleDraft.trim() || "我们家的生活协办空间",
          includeUpcomingGoals: incGoals, includeActiveProgress: incProgress, includeImpactStats: incStats,
        }),
      });
      const j = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) { setFeedback(`没生成：${j.error || "请稍后再试"}`); return; }
      setFeedback("协办链接已生成，发给家人点开就能看，不用登录。");
      await load();
    } catch { setFeedback("网络不太顺畅，没生成，请稍后再试。"); } finally { setBusy(false); }
  };

  const revoke = async () => {
    if (!current || busy) return;
    setBusy(true);
    try {
      const res = await fetch("/api/concierge/spaces", {
        method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ spaceId: current.id }),
      });
      if (!res.ok) { setFeedback("作废失败，请稍后再试。"); return; }
      setFeedback("旧链接已作废，点开会提示失效。需要时再生成一个新的。");
      await load();
    } catch { setFeedback("网络不太顺畅，请稍后再试。"); } finally { setBusy(false); }
  };

  const openFamilyView = async (contractId: string) => {
    if (expanded?.contractId === contractId) { setExpanded(null); return; }
    setExpanded({ contractId, view: null });
    try {
      const res = await fetch(`/api/contracts/${contractId}/family-view`, { cache: "no-store" });
      const j = (await res.json().catch(() => null)) as { view?: FamilyViewData } | null;
      if (res.ok && j?.view) setExpanded({ contractId, view: j.view });
      else {
        setExpanded(null);
        setFeedback("这份合同不在可查看的家庭范围，用直达按钮看您本人的合同即可。");
      }
    } catch {
      setExpanded(null);
      setFeedback("网络不太顺畅，没打开安全视图，请稍后再试。");
    }
  };

  const stats = ws?.stats ?? null;
  const statItems = stats
    ? [
        { value: `${stats.settledCount} 单`, label: "已结案委托" },
        { value: `约 ${stats.estimatedHoursSaved} 小时`, label: "预计省下的时光" },
        { value: `${stats.safetyChecksVerifiedCount} 次`, label: "安全核验守护" },
        { value: `${stats.activeGoalsCount} 条`, label: "长期委托在跑" },
        { value: `${stats.householdRulesCount} 条`, label: "家庭记忆生效" },
      ]
    : [];

  return (
    <section data-testid="concierge-spaces-panel" className="space-y-3 rounded-3xl border border-[var(--color-duo-swan)] bg-white p-4" aria-label="家庭空间">
      <h2 className="flex items-center gap-1.5 text-base font-black text-[var(--color-duo-eel)]">
        <Users className="size-5 text-[var(--color-duo-green-dark)]" aria-hidden="true" />
        家庭空间
      </h2>
      <p className="text-xs leading-relaxed text-[var(--color-duo-wolf)]">
        把我们家的安排和省心战绩整理成一张公开看板，家人点开链接就能看，不用反复追问。
      </p>

      {sessionLoading ? (
        <p className="text-sm text-[var(--color-duo-wolf)]">正在确认登录状态</p>
      ) : !userId ? (
        <div className="space-y-3 rounded-2xl bg-[var(--color-duo-polar)] p-3">
          <p className="text-sm leading-relaxed text-[var(--color-duo-eel)]">登录后就能建家庭协办空间，生成专属链接发给家人看。</p>
          <button type="button" data-testid="concierge-spaces-login" onClick={() => window.location.assign(`/?auth=open&next=${encodeURIComponent("/concierge")}`)} className={btnPrimary} style={{ transition: TRANSITION }}>
            登录后启用家庭空间
          </button>
        </div>
      ) : (
        <>
          {loading && !ws ? (
            <p className="text-sm text-[var(--color-duo-wolf)]">正在读取家庭空间</p>
          ) : (
            <>
              {stats && (
                <div className="rounded-2xl border border-[var(--color-duo-swan)] bg-[var(--color-duo-polar)] p-3" data-testid="concierge-space-stats">
                  <p className="flex items-center gap-1.5 text-sm font-black text-[var(--color-duo-eel)]">
                    <ShieldCheck className="size-4 text-[var(--color-duo-green-dark)]" aria-hidden="true" />
                    我们家的省心战绩名片
                  </p>
                  <div className="mt-2 grid grid-cols-3 gap-2 text-center sm:grid-cols-5">
                    {statItems.map((s) => (
                      <div key={s.label} className="rounded-xl bg-white px-1 py-2">
                        <p className="text-base font-black text-[var(--color-duo-eel)]">{s.value}</p>
                        <p className="mt-0.5 text-[10px] leading-tight text-[var(--color-duo-wolf)]">{s.label}</p>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="rounded-2xl border border-[var(--color-duo-swan)] bg-[var(--color-duo-polar)] p-3">
                <p className="text-sm font-black text-[var(--color-duo-eel)]">家庭组</p>
                {ws?.household ? (
                  <div className="mt-1.5 space-y-2">
                    <p className="text-sm text-[var(--color-duo-wolf)]">
                      {ws.household.name} · {ws.household.memberCount}/5 人
                      {ws.household.myRole ? ` · 我的角色：${ROLE_LABEL[ws.household.myRole] ?? "家庭成员"}` : ""}
                    </p>
                    <p className="flex flex-wrap items-center gap-2 text-sm">
                      <span className="font-bold text-[var(--color-duo-eel)]">邀请码 {ws.household.inviteCode}</span>
                      <button
                        type="button"
                        data-testid="concierge-family-invite-copy"
                        onClick={() => void copyText(ws.household?.inviteCode ?? "", "邀请码已复制，发给家人登录后加入即可。")}
                        className="inline-flex min-h-[36px] items-center gap-1 rounded-full border border-[var(--color-duo-swan)] bg-white px-3 text-xs font-bold text-[var(--color-duo-blue-ink)]"
                        style={{ transition: TRANSITION }}
                      >
                        <Copy className="size-3.5" aria-hidden="true" />
                        一键复制邀请码
                      </button>
                    </p>
                  </div>
                ) : (
                  <div className="mt-1.5 space-y-2">
                    <p className="text-sm text-[var(--color-duo-wolf)]">还没建家庭组，建好后就能邀请家人一起协办、互相代付。</p>
                    <Link href="/workspace/family" data-testid="concierge-space-family-link" className={btnGhost} style={{ transition: TRANSITION }}>
                      去建立家庭组
                    </Link>
                  </div>
                )}
              </div>

              <div className="space-y-2">
                <p className="text-sm font-black text-[var(--color-duo-eel)]">家人正在协办的事</p>
                {!ws || ws.householdContracts.length === 0 ? (
                  <p className="text-sm text-[var(--color-duo-wolf)]">近期还没有家人协办的合同，有新进展会同步到这里。</p>
                ) : (
                  <ul className="space-y-2">
                    {ws.householdContracts.map((c) => (
                      <li key={c.contractId} data-testid="concierge-space-contract-item" className="rounded-2xl border border-[var(--color-duo-swan)] bg-[var(--color-duo-polar)] p-3">
                        <p className="text-sm font-bold text-[var(--color-duo-eel)]">
                          {c.title}
                          <span className="ml-2 text-xs font-bold text-[var(--color-duo-green-ink)]">{FUND_LABEL[c.fundStatus] ?? c.fundStatus}</span>
                        </p>
                        <p className="mt-0.5 text-xs text-[var(--color-duo-wolf)]">
                          {c.categoryName} · 服务者 {c.counterpartyName}
                          {c.amountYuan ? ` · ¥${c.amountYuan}` : ""}
                        </p>
                        <div className="mt-2 flex flex-wrap gap-2">
                          <Link href={`/workspace/contracts/${c.contractId}`} data-testid="concierge-space-contract-link" className={btnPrimary} style={{ transition: TRANSITION }}>
                            直达合同
                          </Link>
                          <button
                            type="button"
                            data-testid="concierge-space-family-view-btn"
                            onClick={() => void openFamilyView(c.contractId)}
                            className={btnGhost}
                            style={{ transition: TRANSITION }}
                          >
                            {expanded?.contractId === c.contractId ? "收起安全视图" : "跨代安全视图"}
                          </button>
                        </div>
                        {expanded?.contractId === c.contractId && expanded.view && (
                          <div className="mt-2" data-testid="concierge-space-family-view">
                            <FamilyContractSafeView contractId={c.contractId} view={expanded.view} />
                          </div>
                        )}
                        {expanded?.contractId === c.contractId && !expanded.view && (
                          <p className="mt-2 text-sm text-[var(--color-duo-wolf)]">正在打开安全视图</p>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="space-y-2.5 rounded-2xl border border-[var(--color-duo-swan)] bg-[var(--color-duo-polar)] p-3">
                <p className="flex items-center gap-1.5 text-sm font-black text-[var(--color-duo-eel)]">
                  <Link2 className="size-4 text-[var(--color-duo-green-dark)]" aria-hidden="true" />
                  微信共享协办链接
                </p>
                <label className="block text-xs font-bold text-[var(--color-duo-wolf)]">
                  看板标题
                  <input data-testid="concierge-space-title-input" value={titleDraft} onChange={(e) => setTitleDraft(e.target.value)} placeholder="我们家的生活协办空间" className="mt-1 min-h-[44px] w-full rounded-2xl border border-[var(--color-duo-swan)] bg-white px-3 py-2 text-base text-[var(--color-duo-eel)] outline-none focus:border-[var(--color-duo-blue)]" />
                </label>
                <div className="flex flex-wrap gap-2">
                  <button type="button" data-testid="concierge-space-toggle-goals" aria-pressed={incGoals} onClick={() => toggle("goals", !incGoals)} className={toggleCls(incGoals)} style={{ transition: TRANSITION }}>近期长期委托 · {incGoals ? "展示" : "隐藏"}</button>
                  <button type="button" data-testid="concierge-space-toggle-progress" aria-pressed={incProgress} onClick={() => toggle("progress", !incProgress)} className={toggleCls(incProgress)} style={{ transition: TRANSITION }}>近期服务安排 · {incProgress ? "展示" : "隐藏"}</button>
                  <button type="button" data-testid="concierge-space-toggle-stats" aria-pressed={incStats} onClick={() => toggle("stats", !incStats)} className={toggleCls(incStats)} style={{ transition: TRANSITION }}>省心战绩 · {incStats ? "展示" : "隐藏"}</button>
                </div>
                {current ? (
                  <>
                    <p className="break-all rounded-xl bg-white px-3 py-2 text-sm font-bold text-[var(--color-duo-blue-ink)]" data-testid="concierge-space-url">{shareUrl}</p>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        data-testid="concierge-space-copy-btn"
                        onClick={() => void copyText(`小肥肥管家给我们家备了一个生活协办空间，点开就能看最近的安排和省心战绩：${shareUrl}`, "分享文案和链接已复制，发到微信群里就行。")}
                        className={btnPrimary}
                        style={{ transition: TRANSITION }}
                      >
                        <Copy className="size-4" aria-hidden="true" />
                        复制微信分享文案+链接
                      </button>
                      <Link href={shareUrl} target="_blank" rel="noreferrer" data-testid="concierge-space-preview-link" className={btnGhost} style={{ transition: TRANSITION }}>
                        <ExternalLink className="size-4" aria-hidden="true" />
                        新窗口预览效果
                      </Link>
                      <button type="button" data-testid="concierge-space-revoke-btn" disabled={busy} onClick={() => void revoke()} className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-2xl border border-[var(--color-duo-swan)] bg-white px-3.5 text-sm font-bold text-[var(--color-duo-orange-ink)] disabled:opacity-40" style={{ transition: TRANSITION }}>
                        <Trash2 className="size-4" aria-hidden="true" />
                        作废此链接
                      </button>
                    </div>
                    <p className="text-xs text-[var(--color-duo-hare)]">已查看 {current.viewCount} 次 · 想要新链接时重新生成即可，旧链接作废后立即失效。</p>
                  </>
                ) : (
                  <button type="button" data-testid="concierge-space-generate-btn" disabled={busy} onClick={() => void generate()} className={`${btnPrimary} w-full`} style={{ transition: TRANSITION }}>
                    {busy ? "正在生成" : "生成微信共享协办链接"}
                  </button>
                )}
                {feedback && <p className="text-sm text-[var(--color-duo-wolf)]" role="status">{feedback}</p>}
              </div>
            </>
          )}
        </>
      )}
    </section>
  );
}
