"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useSession } from "@/components/SessionProvider";
import { useRealtimeSync } from "@/lib/realtime/useRealtimeSync";
import { getBrowserSupabase } from "@/lib/supabase-browser";
import { DEMAND_STATUS_LABELS, FUND_STATUS_LABELS, NEGOTIATION_LABELS, UNKNOWN_STATUS_LABEL } from "./status-labels";
import { ListSkeleton } from "./Skeletons";
import AiProgressCard from "./AiProgress";
import { useWorkspaceView } from "./WorkspaceNav";
import type { DomainFocusSummary } from "@/lib/demand/domain-focus";
import { buildDemandReadingText } from "@/lib/demand/reading-text";
import { speak, stopSpeaking } from "@/lib/speak";
import TrustProfileModal from "./TrustProfileModal";
import AvatarPreset from "@/components/shared/AvatarPreset";

interface DemandRow {
  id: string;
  title: string;
  description: string | null;
  status: string;
  price: number | null;
  budget: number | null;
  demander_id: string | null;
  protocol_id: string | null;
  timeslot_start: string | null;
  created_at: string;
  /** 模块1 需求方公开名片摘要（白名单 DTO，无 PII）。 */
  demander?: {
    id: string;
    displayName: string;
    avatarPreset: string;
    creditScore: number;
    verified: boolean;
  } | null;
}
interface ContractRow {
  id: string;
  demand_id: string | null;
  customer_id: string | null;
  provider_id: string | null;
  fund_status: string | null;
  negotiation_status: string | null;
  negotiation_round: number | null;
  modified_by: string | null;
  amount: number | null;
  created_at: string;
}

/** 友好时间：今天/明天/后天 HH:mm，其余 M月d日 HH:mm（数据渲染于客户端刷新后，无水合风险）。 */
function friendlyTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const now = new Date();
  const startOf = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const dayDiff = Math.round((startOf(d) - startOf(now)) / 86_400_000);
  const hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  if (dayDiff === 0) return `今天 ${hm}`;
  if (dayDiff === 1) return `明天 ${hm}`;
  if (dayDiff === 2) return `后天 ${hm}`;
  return `${d.getMonth() + 1}月${d.getDate()}日 ${hm}`;
}

export default function ProviderView() {
  const router = useRouter();
  const { user } = useSession();
  const { setView } = useWorkspaceView();
  const [hall, setHall] = useState<DemandRow[]>([]);
  const [trustUserId, setTrustUserId] = useState<string | null>(null);
  const [focusByProtocol, setFocusByProtocol] = useState<Record<string, DomainFocusSummary | null>>({});
  // 8A 大厅筛选/搜索/排序 + 服务地点（协议 bizParams.area）
  const [areaByProtocol, setAreaByProtocol] = useState<Record<string, string>>({});
  const [hallQuery, setHallQuery] = useState("");
  const [hallCat, setHallCat] = useState("all");
  const [hallSort, setHallSort] = useState<"new" | "budget" | "time">("new");
  const [hallLoading, setHallLoading] = useState(true);
  const [contracts, setContracts] = useState<ContractRow[]>([]);
  const [matchNotes, setMatchNotes] = useState<Array<{ id: string; title: string; content: string }>>([]);
  const [grabbingId, setGrabbingId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState("");
  const [needsSkills, setNeedsSkills] = useState(false);
  const [needsVerif, setNeedsVerif] = useState(false);
  // 6 批读单经纪人：展开的要点卡 id + 正在朗读的单 id（交互后状态，无水合风险）。
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [speakingId, setSpeakingId] = useState<string | null>(null);

  const toggleSpeak = (d: DemandRow, focus: DomainFocusSummary | null) => {
    if (speakingId === d.id) {
      stopSpeaking();
      setSpeakingId(null);
      return;
    }
    stopSpeaking();
    const ok = speak(buildDemandReadingText(d, focus));
    setSpeakingId(ok ? d.id : null);
    if (!ok) setExpandedId(d.id);
  };

  useEffect(() => () => {
    stopSpeaking();
  }, []);

  const loadAll = useCallback(async () => {
    const sb = getBrowserSupabase();
    if (!sb || !user) { setHallLoading(false); return; }
    // 8A：大厅走服务端聚合接口（协议行 RLS 只放行当事方，直查永远看不到别家单的地点/侧重点）。
    const hallFetch = fetch("/api/demands/hall")
      .then((r) => (r.ok ? r.json() : { demands: [] }))
      .catch(() => ({ demands: [] }));
    const [{ data: contractData }, { data: notes }, hallJson] = await Promise.all([
      sb
        .from("contracts")
        .select("id, demand_id, customer_id, provider_id, fund_status, negotiation_status, negotiation_round, modified_by, amount, created_at")
        .or(`customer_id.eq.${user.id},provider_id.eq.${user.id}`)
        .order("created_at", { ascending: false })
        .limit(30),
      sb
        .from("notifications")
        .select("id, title, content")
        .eq("user_id", user.id)
        .eq("type", "demand_match")
        .order("created_at", { ascending: false })
        .limit(5),
      hallFetch,
    ]);
    const hallRows = (hallJson as { demands?: Array<DemandRow & { area: string | null; focus: DomainFocusSummary | null }> }).demands ?? [];
    if (Array.isArray(hallRows)) {
      setHall(hallRows as DemandRow[]);
      const map: Record<string, DomainFocusSummary | null> = {};
      const areaMap: Record<string, string> = {};
      for (const d of hallRows) {
        if (!d.protocol_id) continue;
        map[d.protocol_id] = d.focus ?? null;
        if (d.area) areaMap[d.protocol_id] = d.area;
      }
      setFocusByProtocol(map);
      setAreaByProtocol(areaMap);
    }
    if (contractData) setContracts(contractData as ContractRow[]);
    if (notes) setMatchNotes(notes as Array<{ id: string; title: string; content: string }>);
    setHallLoading(false);
  }, [user]);

  useEffect(() => {
    void (async () => {
      await loadAll();
    })();
  }, [loadAll]);

  // 13B 大厅实时：新单发布/接单状态变化秒级刷新（无需手动刷新），切后台回来自动补拉。
  useRealtimeSync({
    channelName: `hall:${user?.id ?? "anon"}`,
    subscriptions: [
      { table: "demands" },
      ...(user?.id
        ? [
            { table: "contracts", filter: `customer_id=eq.${user.id}` },
            { table: "contracts", filter: `provider_id=eq.${user.id}` },
          ]
        : []),
    ],
    onChange: () => {
      void loadAll();
    },
    enabled: !!user?.id,
  });

  const grab = async (d: DemandRow) => {
    setErrorMsg("");
    setNeedsSkills(false);
    setNeedsVerif(false);
    setGrabbingId(d.id);
    try {
      const res = await fetch(`/api/demands/${d.id}/assign`, { method: "POST" });
      const j = (await res.json().catch(() => ({}))) as {
        contractId?: string;
        code?: string;
        reason?: string;
        error?: string;
        message?: string;
      };
      if (!res.ok) {
        if (j.code === "SKILLS_CERT_REQUIRED") {
          setNeedsSkills(true);
          setErrorMsg("该技能被判定为高风险，需要先补充证照并通过门禁后才能接单。");
        } else if (j.code === "VERIFICATION_REQUIRED") {
          setNeedsVerif(true);
          setErrorMsg(j.reason || "接单前需要先完成实名认证，完成后即可接单。");
        } else if (j.code === "SELF_GRAB_FORBIDDEN") {
          setErrorMsg("这是您自己发布的单，不能自己接自己的单。");
        } else {
          setErrorMsg(j.reason || j.message || j.error || "接单失败，可能已被别人接走，请刷新大厅。");
        }
        await loadAll();
        return;
      }
      if (j.contractId) {
        router.push(`/workspace/contracts/${j.contractId}`);
        return;
      }
      await loadAll();
    } catch {
      setErrorMsg("接单请求失败，请检查网络后重试。");
    } finally {
      setGrabbingId(null);
    }
  };

  const todoLabel = (c: ContractRow): string => {
    if (c.fund_status === "SETTLED") return "已结算（可互评）";
    if (c.fund_status === "CANCELLED") return "已作废";
    if (c.negotiation_status === "PENDING_COUNTERPARTY_CONFIRM") {
      return c.modified_by === user?.id ? "已发起修改，等对方确认" : "等我确认修改约定";
    }
    if (c.fund_status === "HELD") return "履约进行中";
    if (c.negotiation_status === "DRAFT") {
      // 8A 角色分词：付款动作只有需求方能执行，服务方胶囊只说「待需求方付款」。
      return c.customer_id === user?.id ? "去付款托管" : "待需求方付款";
    }
    return FUND_STATUS_LABELS[c.fund_status ?? ""] ?? UNKNOWN_STATUS_LABEL;
  };

  const hallCats = useMemo(() => {
    const scenes = new Set<string>();
    for (const d of hall) {
      const scene = d.protocol_id ? focusByProtocol[d.protocol_id]?.scene : null;
      if (scene) scenes.add(scene);
    }
    return [...scenes];
  }, [hall, focusByProtocol]);

  const filteredHall = useMemo(() => {
    const q = hallQuery.trim().toLowerCase();
    const rows = hall.filter((d) => {
      const focus = d.protocol_id ? focusByProtocol[d.protocol_id] : null;
      if (hallCat !== "all" && focus?.scene !== hallCat) return false;
      if (!q) return true;
      const area = d.protocol_id ? (areaByProtocol[d.protocol_id] ?? "") : "";
      const hay = `${d.title} ${d.description ?? ""} ${area} ${focus?.scene ?? ""} ${(focus?.tags ?? []).join(" ")}`.toLowerCase();
      return hay.includes(q);
    });
    if (hallSort === "budget") {
      rows.sort((a, b) => Number(b.price ?? b.budget ?? 0) - Number(a.price ?? a.budget ?? 0));
    } else if (hallSort === "time") {
      rows.sort((a, b) => {
        const ta = a.timeslot_start ? Date.parse(a.timeslot_start) : Number.POSITIVE_INFINITY;
        const tb = b.timeslot_start ? Date.parse(b.timeslot_start) : Number.POSITIVE_INFINITY;
        return ta - tb;
      });
    }
    return rows;
  }, [hall, hallCat, hallQuery, hallSort, focusByProtocol, areaByProtocol]);

  return (
    <div className="space-y-8">
      {matchNotes.length > 0 && (
        <section className="rounded-3xl border border-[var(--color-duo-green)]/40 bg-[var(--color-duo-polar)] p-4">
          <h2 className="text-sm font-bold text-[var(--color-duo-green-ink)]">最新匹配推送（真实通知）</h2>
          <ul className="mt-2 space-y-1 text-sm text-[var(--color-duo-green-ink)]">
            {matchNotes.map((n) => (
              <li key={n.id}>• {n.title}：{n.content}</li>
            ))}
          </ul>
        </section>
      )}

      {errorMsg && (
        <div className="rounded-xl bg-red-50 px-4 py-3 text-sm text-red-800">
          {errorMsg}
          {needsSkills && (
            <>
              {" "}
              <Link href="/workspace/skills" className="font-medium underline">
                去我的技能档案补证照 →
              </Link>
            </>
          )}
          {needsVerif && (
            <>
              {" "}
              <Link
                href={`/verification?next=${encodeURIComponent(
                  typeof window !== "undefined" ? `${window.location.pathname}${window.location.search}` : "/",
                )}`}
                className="font-medium underline"
              >
                去完成实名认证 →
              </Link>
            </>
          )}
        </div>
      )}

      <section>
        <h2 className="text-lg font-bold text-[var(--color-duo-eel)]">需求大厅（可接单）</h2>
        <p className="mt-1 text-sm text-[var(--color-duo-wolf)]">点【立即接单】即确认接下这单；接单要点源自需求方要约，AI 只是辅助整理成协议，跳到协议页与需求方确认后担保付款。</p>
        {hall.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-2" data-testid="hall-filters">
            <input
              value={hallQuery}
              onChange={(e) => setHallQuery(e.target.value)}
              placeholder="搜标题 / 地点 / 关键词"
              aria-label="搜索大厅需求"
              className="min-h-[44px] min-w-0 flex-1 rounded-full border border-[var(--color-duo-swan)] bg-white px-3.5 text-base text-[var(--color-duo-eel)] shadow-sm focus:border-[var(--color-duo-blue)] focus:outline-none sm:max-w-56"
            />
            <select
              value={hallCat}
              onChange={(e) => setHallCat(e.target.value)}
              aria-label="按类目筛选"
              className="min-h-[44px] rounded-full border border-[var(--color-duo-swan)] bg-white px-3 text-sm text-[var(--color-duo-eel)] shadow-sm"
            >
              <option value="all">全部类目</option>
              {hallCats.map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
            <select
              value={hallSort}
              onChange={(e) => setHallSort(e.target.value as "new" | "budget" | "time")}
              aria-label="排序方式"
              className="min-h-[44px] rounded-full border border-[var(--color-duo-swan)] bg-white px-3 text-sm text-[var(--color-duo-eel)] shadow-sm"
            >
              <option value="new">最新发布</option>
              <option value="budget">预算从高到低</option>
              <option value="time">约定时间最近</option>
            </select>
          </div>
        )}
        {grabbingId && (
          <div className="mt-3">
            <AiProgressCard steps={["读取需求动态条款", "匹配行业保障规范", "正在撰写专属《智能协议》…"]} />
          </div>
        )}
        {hallLoading ? (
          <div className="mt-3">
            <ListSkeleton rows={3} />
          </div>
        ) : hall.length === 0 ? (
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <p className="text-sm text-[var(--color-duo-wolf)]">大厅暂时没有开放中的需求，等别人发单后这里会出现。</p>
            <Link href="/workspace/skills" className="inline-flex min-h-[44px] items-center rounded-full bg-[var(--color-duo-green)] shadow-sm px-4 py-1.5 text-sm font-medium text-neutral-900 hover:brightness-105">
              去完善技能档案
            </Link>
          </div>
        ) : null}
        {hall.length > 0 && filteredHall.length === 0 && (
          <p className="mt-3 text-sm text-[var(--color-duo-wolf)]">
            没有符合筛选条件的需求，换个关键词或类目试试。
            <button type="button" onClick={() => { setHallQuery(""); setHallCat("all"); }} className="ml-1 font-medium text-[var(--color-duo-blue-ink)] underline">
              清除筛选
            </button>
          </p>
        )}
        <div className="mt-3 space-y-3">
          {filteredHall.map((d) => {
            const mine = d.demander_id === user?.id;
            const focus = d.protocol_id ? focusByProtocol[d.protocol_id] : null;
            return (
              <div key={d.id} className="duo-rise flex flex-wrap items-center gap-3 rounded-3xl border border-[var(--color-duo-swan)]/70 bg-white px-4 py-3 shadow-[0_2px_16px_rgba(15,23,42,0.04)]">
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium text-[var(--color-duo-eel)]">{d.title}</div>
                  <div className="mt-0.5 line-clamp-2 text-xs text-[var(--color-duo-wolf)]">{d.description ?? ""}</div>
                  {focus && (
                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                      {focus.scene && (
                        <span className="rounded-full bg-[var(--color-duo-green)] px-2 py-0.5 text-[11px] font-bold text-neutral-900">{focus.scene}</span>
                      )}
                      {focus.tags.map((t) => (
                        <span key={t} className="rounded-full bg-[var(--color-duo-blue-mist)] px-2 py-0.5 text-[11px] font-medium text-[var(--color-duo-blue-ink)]">{t}</span>
                      ))}
                      {focus.values.length > 0 && (
                        <span className="text-[11px] text-[var(--color-duo-wolf)]">关注点：{focus.values.join(" · ")}</span>
                      )}
                    </div>
                  )}
                  <div className="mt-1 text-xs text-[var(--color-duo-wolf)]">
                    {DEMAND_STATUS_LABELS[d.status] ?? UNKNOWN_STATUS_LABEL}
                    {(d.price ?? d.budget) != null && <> · 需求方预算 ¥{d.price ?? d.budget}</>}
                    {d.timeslot_start && <> · 约定 {friendlyTime(d.timeslot_start)}</>}
                    <> · 地点：{d.protocol_id ? (areaByProtocol[d.protocol_id] ?? "见详情") : "见详情"}</>
                    {(d as { allowProviderQuote?: boolean }).allowProviderQuote && (
                      <span className="ml-1 rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-800">
                        支持师傅报价
                      </span>
                    )}
                  </div>
                  {d.demander && (
                    <button
                      type="button"
                      data-testid="hall-demander-trust"
                      onClick={() => setTrustUserId(d.demander!.id)}
                      className="mt-1.5 inline-flex min-h-[36px] items-center gap-1.5 rounded-full border border-[var(--color-duo-swan)] bg-white px-2.5 py-1 text-xs font-medium text-[var(--color-duo-eel)] shadow-sm hover:border-[var(--color-duo-blue)]"
                    >
                      <AvatarPreset preset={d.demander.avatarPreset} label={d.demander.displayName} size={22} />
                      需求方：{d.demander.displayName}
                      {d.demander.verified && <span className="text-[var(--color-duo-green-ink)]">🛡️实名</span>}
                      <span className="text-[var(--color-duo-wolf)]">信用 {d.demander.creditScore}</span>
                    </button>
                  )}
                  {/* 6 批供给方经纪人：10 秒读单要点 + 听一听（忙碌师傅免细看） */}
                  <div className="mt-2 flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => setExpandedId((v) => (v === d.id ? null : d.id))}
                      aria-expanded={expandedId === d.id}
                      className="inline-flex min-h-[44px] items-center rounded-full border border-[var(--color-duo-blue)] bg-white px-3.5 py-1.5 text-xs font-medium text-[var(--color-duo-blue-ink)] shadow-sm hover:bg-[var(--color-duo-blue-mist)]"
                    >
                      ✨ AI 读单要点
                    </button>
                    <button
                      type="button"
                      onClick={() => toggleSpeak(d, focus)}
                      aria-pressed={speakingId === d.id}
                      className={`inline-flex min-h-[44px] items-center rounded-full px-3.5 py-1.5 text-xs font-medium shadow-sm transition ${
                        speakingId === d.id
                          ? "bg-[var(--color-duo-eel)] text-white"
                          : "border border-[var(--color-duo-swan)] bg-white text-[var(--color-duo-eel)] hover:bg-[var(--color-duo-polar)]"
                      }`}
                    >
                      {speakingId === d.id ? "⏹ 停止播报" : "🔊 听一听要点"}
                    </button>
                  </div>
                  {expandedId === d.id && (
                    <p className="duo-rise mt-2 rounded-2xl bg-[var(--color-duo-blue-mist)] px-3 py-2 text-xs leading-5 text-[var(--color-duo-blue-ink)]">
                      {buildDemandReadingText(d, focus)}
                    </p>
                  )}
                </div>
                <button
                  disabled={mine || grabbingId === d.id}
                  onClick={() => void grab(d)}
                  className="inline-flex min-h-[44px] items-center rounded-full bg-[var(--color-duo-eel)] px-4 py-1.5 text-sm font-medium text-white hover:bg-[var(--color-duo-wolf)] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {grabbingId === d.id ? "AI 正在生成智能协议…" : mine ? "不可接自己单" : "立即接单（AI 生成智能协议）"}
                </button>
              </div>
            );
          })}
        </div>
      </section>

      <section>
        <h2 className="text-lg font-bold text-[var(--color-duo-eel)]">我参与的合同</h2>
        {hallLoading ? (
          <div className="mt-3">
            <ListSkeleton rows={1} />
          </div>
        ) : contracts.length === 0 ? (
          <div className="mt-2 flex flex-wrap items-center gap-3">
            <p className="text-sm text-[var(--color-duo-wolf)]">还没有参与任何合同，去大厅接一单试试。</p>
            <button
              onClick={() => setView("demander")}
              className="inline-flex min-h-[44px] items-center rounded-full bg-[var(--color-duo-green)] shadow-sm px-4 py-1.5 text-sm font-medium text-neutral-900 hover:brightness-105"
            >
              先去发布第一单
            </button>
          </div>
        ) : null}
        <div className="mt-3 space-y-3">
          {contracts.map((c) => (
            <div key={c.id} className="flex flex-wrap items-center gap-3 rounded-xl border border-[var(--color-duo-swan)] bg-white px-4 py-3 shadow-sm">
              <div className="min-w-0 flex-1">
                <div className="text-sm font-medium text-[var(--color-duo-eel)]">
                  合同 ¥{c.amount ?? "—"}
                  <span className="ml-2 rounded-full bg-[var(--color-duo-polar)] px-2 py-0.5 text-xs text-[var(--color-duo-wolf)]">{todoLabel(c)}</span>
                </div>
                <div className="mt-0.5 text-xs text-[var(--color-duo-wolf)]">
                  {FUND_STATUS_LABELS[c.fund_status ?? ""] ?? UNKNOWN_STATUS_LABEL}
                  {" · "}
                  {NEGOTIATION_LABELS[c.negotiation_status ?? "NONE"] ?? UNKNOWN_STATUS_LABEL}
                  {" · "}
                  {c.customer_id === user?.id ? "我是需求方" : "我是服务方"}
                </div>
              </div>
              <Link
                href={`/workspace/contracts/${c.id}`}
                className="rounded-full bg-[var(--color-duo-eel)] px-4 py-1.5 text-sm font-medium text-white hover:bg-[var(--color-duo-wolf)]"
              >
                打开智能协议
              </Link>
            </div>
          ))}
        </div>
      </section>

      <TrustProfileModal userId={trustUserId} onClose={() => setTrustUserId(null)} />
    </div>
  );
}
