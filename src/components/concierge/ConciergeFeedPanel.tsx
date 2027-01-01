"use client";
/**
 * 动态简报 Feed（第 1 切片）：读取登录用户真实委托列表（与 DemanderView 同口径查 demands
 * 表并映射最新合同），按管家口吻播报每笔委托最新状态；Realtime + 30 秒轮询双路保鲜，
 * 每项给订单/合同直达入口。未登录给登录引导，不编造任何订单数据。
 */
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ArrowRight, Newspaper } from "lucide-react";
import { getBrowserSupabase } from "@/lib/supabase-browser";
import { useRealtimeSync } from "@/lib/realtime/useRealtimeSync";
import { resolveCanonicalCategory } from "@/base/order/canonical-categories";
const TRANSITION = "all 300ms cubic-bezier(0.16, 1, 0.3, 1)" as const;
interface DemandRow {
  id: string;
  protocol_id: string | null;
  title: string;
  status: string;
  price: number | null;
  budget: number | null;
  matched_provider_id: string | null;
  timeslot_start: string | null;
  created_at: string;
}
interface ContractLite {
  id: string;
  fund_status: string;
  settled_at?: string | null;
  amount?: number | null;
  provider_id?: string | null;
  category?: string | null;
}
function categoryOfTerms(terms: unknown): string | null {
  let obj: Record<string, unknown> | null = null;
  if (terms && typeof terms === "object") obj = terms as Record<string, unknown>;
  else if (typeof terms === "string" && terms) {
    try { obj = JSON.parse(terms) as Record<string, unknown>; } catch { obj = null; }
  }
  const c = obj?.category;
  return typeof c === "string" && c ? c : null;
}
function narrate(row: DemandRow, contract: ContractLite | undefined): { headline: string; detail: string } {
  const title = row.title || "本地服务委托";
  if (row.status === "CANCELLED" || row.status === "CANCELED") {
    return { headline: `「${title}」已取消，这单先放下了`, detail: "需要时重新说一声，我再帮您发起。" };
  }
  if (row.status === "COMPLETED" || row.status === "SETTLED") {
    return { headline: `「${title}」已完成，服务已收尾`, detail: "辛苦了，验收和评价都可以在订单里完成。" };
  }
  if (contract) {
    return { headline: `「${title}」已成合同，等待履约验收`, detail: `当前款项状态：${contract.fund_status}，有进展我会第一时间告诉您。` };
  }
  if (row.matched_provider_id) {
    return { headline: `「${title}」已有服务方接单，正在对接`, detail: "确认时间和细节后就能安心等上门了。" };
  }
  if (row.status === "OPEN" || row.status === "BOOKED" || row.status === "PENDING") {
    return { headline: `「${title}」已发出，正在派单中`, detail: "周边合适的服务方会陆续收到邀请，有报价我来帮您比对。" };
  }
  return { headline: `「${title}」最新状态：${row.status}`, detail: "我会持续盯着，有新动静就告诉您。" };
}
export interface ConciergeFeedPanelProps {
  userId: string | null;
  butlerName: string;
  sessionLoading?: boolean;
  onGoChat?: () => void;
}
export default function ConciergeFeedPanel({ userId, butlerName, sessionLoading = false, onGoChat }: ConciergeFeedPanelProps) {
  const [rows, setRows] = useState<DemandRow[]>([]);
  const [contractByDemand, setContractByDemand] = useState<Record<string, ContractLite>>({});
  const [providerNameById, setProviderNameById] = useState<Record<string, string>>({});
  const [briefingContractIds, setBriefingContractIds] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(false);
  const load = useCallback(async () => {
    const sb = getBrowserSupabase();
    if (!sb || !userId) return;
    setLoading(true);
    try {
      const { data } = await sb
        .from("demands")
        .select("id, protocol_id, title, status, price, budget, matched_provider_id, timeslot_start, created_at")
        .eq("demander_id", userId)
        .order("created_at", { ascending: false })
        .limit(20);
      const list = (data ?? []) as DemandRow[];
      setRows(list);
      if (list.length > 0) {
        const ids = list.map((r) => r.id);
        const { data: contracts } = await sb
          .from("contracts")
          .select("id, demand_id, fund_status, settled_at, amount, provider_id, terms")
          .in("demand_id", ids)
          .order("created_at", { ascending: false });
        const map: Record<string, ContractLite> = {};
        const providerIds = new Set<string>();
        for (const c of (contracts ?? []) as Array<Record<string, unknown>>) {
          const demandId = String(c.demand_id ?? "");
          if (demandId && !map[demandId]) {
            map[demandId] = {
              id: String(c.id),
              fund_status: String(c.fund_status ?? ""),
              settled_at: typeof c.settled_at === "string" ? c.settled_at : null,
              amount: typeof c.amount === "number" ? c.amount : null,
              provider_id: typeof c.provider_id === "string" ? c.provider_id : null,
              category: categoryOfTerms(c.terms) ?? null,
            };
            if (typeof c.provider_id === "string" && c.provider_id) providerIds.add(c.provider_id);
          }
        }
        setContractByDemand(map);
        // 第 3 切片：已结算条补脱敏服务者昵称 + 是否含安心简报（evidence_log 只读探测，失败不显徽标）。
        if (providerIds.size > 0) {
          const { data: profs } = await sb.from("profiles").select("id, name").in("id", [...providerIds]);
          const names: Record<string, string> = {};
          for (const pf of (profs ?? []) as Array<{ id: string; name?: string | null }>) {
            if (pf.name) names[pf.id] = pf.name;
          }
          setProviderNameById(names);
        }
        try {
          const { data: logs } = await sb
            .from("evidence_log")
            .select("payload")
            .eq("event_type", "safety_briefing")
            .order("created_at", { ascending: false })
            .limit(30);
          const idsWithBriefing = new Set<string>();
          for (const r of (logs ?? []) as Array<{ payload?: Record<string, unknown> }>) {
            const cid = r.payload?.contract_id;
            if (typeof cid === "string") idsWithBriefing.add(cid);
          }
          setBriefingContractIds(idsWithBriefing);
        } catch {
          /* 简报探测失败仅不显示徽标 */
        }
      }
    } catch {
      /* 列表加载失败保留上次内容，下个轮询周期再试 */
    } finally {
      setLoading(false);
    }
  }, [userId]);
  useEffect(() => {
    if (!userId) return;
    const t = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(t);
  }, [userId, load]);
  useEffect(() => {
    if (!userId) return;
    const t = setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, 30_000);
    return () => clearInterval(t);
  }, [userId, load]);
  useRealtimeSync({
    channelName: `concierge-feed:${userId ?? "anon"}`,
    subscriptions: userId
      ? [
          { table: "contracts", filter: `customer_id=eq.${userId}` },
          { table: "demand_quotes" },
        ]
      : [],
    onChange: () => void load(),
    enabled: !!userId,
  });
  return (
    <section
      data-testid="concierge-feed-panel"
      className="rounded-3xl border border-[var(--color-duo-swan)] bg-white p-4"
      aria-label="动态简报"
    >
      <h2 className="flex items-center gap-1.5 text-base font-black text-[var(--color-duo-eel)]">
        <Newspaper className="size-5 text-[var(--color-duo-green-dark)]" aria-hidden="true" />
        动态简报
      </h2>
      <p className="mt-1 text-xs leading-relaxed text-[var(--color-duo-wolf)]">
        {butlerName}帮您盯着每一笔委托，状态有变化就第一时间播报。
      </p>
      {sessionLoading ? (
        <p className="mt-3 text-sm text-[var(--color-duo-wolf)]">正在确认登录状态</p>
      ) : !userId ? (
        <div className="mt-3 space-y-3">
          <p className="text-sm leading-relaxed text-[var(--color-duo-eel)]">登录后，我会把您的委托进度按最新动态播报在这里，派单、报价、成合同都不用您反复去翻订单列表。</p>
          <button
            type="button"
            data-testid="concierge-feed-login"
            onClick={() => window.location.assign(`/?auth=open&next=${encodeURIComponent("/concierge")}`)}
            className="inline-flex min-h-[44px] items-center justify-center rounded-2xl bg-[var(--color-duo-green)] px-4 text-sm font-bold text-[var(--color-duo-eel)]"
            style={{ transition: TRANSITION }}
          >
            登录后看我的动态
          </button>
        </div>
      ) : loading && rows.length === 0 ? (
        <p className="mt-3 text-sm text-[var(--color-duo-wolf)]">正在读取您的委托动态</p>
      ) : rows.length === 0 ? (
        <div className="mt-3 space-y-3">
          <p className="text-sm leading-relaxed text-[var(--color-duo-eel)]">还没有委托记录。去主线对话说说想办的事，我帮您整理成委托卡发起。</p>
          {onGoChat && (
            <button
              type="button"
              data-testid="concierge-feed-go-chat"
              onClick={onGoChat}
              className="inline-flex min-h-[44px] items-center justify-center rounded-2xl bg-[var(--color-duo-green)] px-4 text-sm font-bold text-[var(--color-duo-eel)]"
              style={{ transition: TRANSITION }}
            >
              去主线对话聊聊
            </button>
          )}
        </div>
      ) : (
        <ul className="mt-3 space-y-2.5">
          {rows.map((row) => {
            const contract = contractByDemand[row.id];
            const note = narrate(row, contract);
            return (
              <li
                key={row.id}
                data-testid="concierge-feed-item"
                data-demand-id={row.id}
                className="rounded-2xl border border-[var(--color-duo-swan)] bg-[var(--color-duo-polar)] px-3 py-3"
              >
                <p className="text-sm font-black leading-relaxed text-[var(--color-duo-eel)]">{note.headline}</p>
                <p className="mt-0.5 text-sm text-[var(--color-duo-wolf)]">{note.detail}</p>
                {contract?.settled_at && (
                  <p className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-[var(--color-duo-wolf)]" data-testid="concierge-feed-settled">
                    <span>
                      已结案 {new Date(contract.settled_at).toLocaleString()}
                      {contract.category ? ` · ${resolveCanonicalCategory(contract.category)?.name ?? contract.category}` : ""}
                      {contract.provider_id && providerNameById[contract.provider_id] ? ` · 服务者 ${providerNameById[contract.provider_id]}` : ""}
                      {contract.amount ? ` · ¥${contract.amount}` : ""}
                    </span>
                    {briefingContractIds.has(contract.id) && (
                      <span className="rounded-full bg-[var(--color-duo-blue-mist)] px-2 py-0.5 text-[10px] font-bold text-[var(--color-duo-blue-ink)]" data-testid="concierge-feed-briefing-badge">
                        含安心简报
                      </span>
                    )}
                  </p>
                )}
                <p className="mt-1 text-xs text-[var(--color-duo-hare)]">
                  发起于 {new Date(row.created_at).toLocaleString()}
                  {row.budget ? ` · 预算 ¥${row.budget}` : row.price ? ` · 金额 ¥${row.price}` : ""}
                </p>
                <div className="mt-2 flex flex-wrap gap-2">
                  <Link
                    href={`/workspace/orders?highlight=${encodeURIComponent(row.id)}`}
                    data-testid="concierge-feed-order-link"
                    className="inline-flex min-h-[44px] items-center gap-1 rounded-2xl bg-[var(--color-duo-green)] px-3.5 text-sm font-bold text-[var(--color-duo-eel)]"
                  >
                    查看订单进度
                    <ArrowRight className="size-4" aria-hidden="true" />
                  </Link>
                  {contract && (
                    <Link
                      href={`/workspace/contracts/${contract.id}`}
                      data-testid="concierge-feed-contract-link"
                      className="inline-flex min-h-[44px] items-center gap-1 rounded-2xl border border-[var(--color-duo-swan)] bg-white px-3.5 text-sm font-bold text-[var(--color-duo-blue-ink)]"
                    >
                      查看合同工作台
                      <ArrowRight className="size-4" aria-hidden="true" />
                    </Link>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
