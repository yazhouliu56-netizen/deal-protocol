"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useSession } from "@/components/SessionProvider";
import { useRealtimeSync } from "@/lib/realtime/useRealtimeSync";
import { getBrowserSupabase } from "@/lib/supabase-browser";
import { DEMAND_STATUS_LABELS, FUND_STATUS_LABELS, NEGOTIATION_LABELS, UNKNOWN_STATUS_LABEL } from "./status-labels";
import { ListSkeleton } from "./Skeletons";
import DuoEmpty from "@/components/shared/DuoEmpty";
import { formatYuan } from "@/lib/format";
import { FileText, Inbox } from "lucide-react";
import AiProgressCard from "./AiProgress";
import { useWorkspaceView } from "./WorkspaceNav";
import type { DomainFocusSummary } from "@/lib/demand/domain-focus";
import { buildDemandReadingText } from "@/lib/demand/reading-text";
import { speak, stopSpeaking } from "@/lib/speak";
import TrustProfileModal from "./TrustProfileModal";
import ConfirmDialog from "./ConfirmDialog";
import AvatarPreset from "@/components/shared/AvatarPreset";
import dynamic from "next/dynamic";
import { useVoiceConversation } from "@/adapters/ai/voice/useVoiceConversation";
import { parseHallVoiceIntent } from "@/lib/provider/voice-intent";
import { WebGeoSrc } from "@/adapters/geo/geoAdapter";
import { geoFromName } from "@/base/geo/geo";
import RecurringPlans from "./RecurringPlans";
import ScheduleWeek from "./ScheduleWeek";
import OnboardingChecklist from "./OnboardingChecklist";
import { Bot, CalendarDays, LayoutGrid, Map as MapIcon, MapPin, MessageCircle, Mic, Monitor, ShieldCheck, SlidersHorizontal, Sparkles, Square, Target, TriangleAlert, Volume2 } from "lucide-react";
import { type CommissionPolicy, type CommissionValueType } from "@/base/pricing/commission"; import HallPerfSprintStrip from "./HallPerfSprintStrip"; import { hallCardArea, hallNetPreviewFor } from "@/lib/hall/net-preview"; import { deriveDemandWindow, windowsOverlap } from "@/base/dispatch/timeslot-conflict"; import HallWaveDeclineButton from "./HallWaveDeclineButton"; import HallTaboosBadge from "./HallTaboosBadge";

const MapViewLazy = dynamic(() => import("@/components/shared/MapView"), {
  ssr: false,
  loading: () => <div className="flex h-full items-center justify-center rounded-2xl bg-[var(--color-duo-polar)] text-xs text-[var(--color-duo-wolf)]">地图加载中…</div>,
});

interface DemandRow {
  id: string;
  title: string;
  description: string | null;
  status: string;
  price: number | null;
  budget: number | null;
  demander_id: string | null;
  timeslot_start: string | null;
  timeslot_end?: string | null; startsAt?: string | null; durationMinutes?: number | null;
  created_at: string;
  /** 模块1 下单人公开名片摘要（白名单 DTO，无 PII）。 */
  demander?: {
    id: string;
    displayName: string;
    avatarPreset: string;
    creditScore: number;
    verified: boolean;
  } | null;
  /** 模块2 距离/模式/风险扩展字段（服务端计算下发）。 */
  allowProviderQuote?: boolean;
  distanceKm?: number | null;
  onlineOnly?: boolean;
  quoteMode?: "A1" | "A2" | "B";
  riskHigh?: boolean;
  matchLabel?: string | null;
  publicLat?: number;
  publicLng?: number;
  commissionRate?: number;
  commissionYuan?: number;
  valueType?: CommissionValueType;
  commissionOverrideRate?: number | null;
  isTargetedForMe?: boolean;
  targetProtected?: boolean;
  /** 批20：家庭归因与「我被该家庭列为严选固定师傅」标记（服务端计算）。 */
  accountGroupId?: string | null;
  isHouseholdFixedForMe?: boolean;
  /** 第1B刀波次标记（服务端布尔面）：首波候选/已拒单优先派单。 */
  isWave1Candidate?: boolean;
  hasDeclinedWave1?: boolean;
  /** 第2A刀家庭共享禁忌（服务端脱敏下发）。 */
  householdTaboos?: string[];
  /** 批19B 顺路好单标记（服务端纯时空计算：≤3.5km + 时段缓冲 ≥30 分钟）。 */
  enroute?: { distanceKm: number; bufferMinutes: number; label: string } | null;
  area?: string | null;
  focus?: { scene?: string | null; tags?: string[] } | null;
}

interface ViewerGate {
  verified: boolean;
  skillsGate: string | null;
  highRiskNoCert: boolean;
  hasLocation: boolean;
  bookedSlots: Array<{ start: string | null; end: string | null }>;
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

export default function ProviderView({ ordersOnly = false }: { ordersOnly?: boolean } = {}) {
  const router = useRouter();
  const { user } = useSession();
  const { setView } = useWorkspaceView();
  const [hall, setHall] = useState<DemandRow[]>([]);
  const [trustUserId, setTrustUserId] = useState<string | null>(null);
  const [focusByDemand, setFocusByDemand] = useState<Record<string, DomainFocusSummary | null>>({});
  // 8A 大厅筛选/搜索/排序 + 服务地点（脱敏 area，以 demand id 为本地键，不再下发 protocol_id）
  const [areaByDemand, setAreaByDemand] = useState<Record<string, string>>({});
  const [hallQuery, setHallQuery] = useState("");
  // 模块10 语音/文本复杂意图解析后的价格区间（与类目/距离筛选叠加）
  const [hallMinPrice, setHallMinPrice] = useState<number | null>(null);
  const [hallMaxPrice, setHallMaxPrice] = useState<number | null>(null);
  const [hallCat, setHallCat] = useState("all");
  const [hallSort, setHallSort] = useState<"new" | "budget" | "time" | "distance">("new");
  // 批19B 顺路好单参谋筛选（开启后仅看顺路单且按顺路距离置顶）
  const [enrouteOnly, setEnrouteOnly] = useState(false);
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
  // 模块2：事前防呆信号 / 距离筛选 / 视图切换 / 报价表单 / 语音筛单
  const [viewerGate, setViewerGate] = useState<ViewerGate | null>(null);
  const [hallDist, setHallDist] = useState<"all" | "3" | "5" | "10" | "online">("all");
  const [viewMode, setViewMode] = useState<"list" | "map">("list");
  const [quoteForId, setQuoteForId] = useState<string | null>(null);
  const [quoteAmountText, setQuoteAmountText] = useState("");
  const [quoteMsgText, setQuoteMsgText] = useState("");
  const [quoteBusy, setQuoteBusy] = useState(false);
  // 模块10 AI 报价智囊：展开报价窗时按类目/距离取服务端估价区间
  const [quoteAdvice, setQuoteAdvice] = useState<{ minYuan: number; maxYuan: number; recommendedYuan: number; floorYuan: number } | null>(null);
  const [quoteWriteBusy, setQuoteWriteBusy] = useState(false);
  const quoteAdviceForRef = useRef<string | null>(null);
  // 批14 档期视图标签（大厅/我的档期），支持 ?view=schedule 深链（挂载后读取避水合）
  const [providerTab, setProviderTab] = useState<"hall" | "schedule">("hall");
  useEffect(() => {
    queueMicrotask(() => {
      try {
        if (new URLSearchParams(window.location.search).get("view") === "schedule") setProviderTab("schedule");
      } catch {
        /* 参数读取失败保持大厅 */
      }
    });
  }, []);
  // 批13 在线心跳：挂载即续期 + 每 5 分钟续期（关页后由 matcher 按窗口过滤僵尸在线）
  useEffect(() => {
    if (!user?.id) return;
    const beat = () => {
      void fetch("/api/provider/heartbeat", { method: "POST" }).catch(() => {});
    };
    beat();
    const t = setInterval(beat, 5 * 60_000);
    return () => clearInterval(t);
  }, [user?.id]);
  useEffect(() => {
    if (!quoteForId || quoteAdviceForRef.current === quoteForId) return;
    const demand = hall.find((x) => x.id === quoteForId);
    if (!demand) return;
    quoteAdviceForRef.current = quoteForId;
    let cancelled = false;
    void (async () => {
      try {
        const r = await fetch("/api/pricing/estimate", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            category: demand.focus?.scene ?? demand.title,
            note: demand.description ?? "",
            distanceKm: demand.distanceKm ?? undefined,
            guidedValues: {},
            extras: [],
          }),
        });
        const j = (await r.json().catch(() => null)) as { suggestion?: { minYuan: number; maxYuan: number; recommendedYuan: number; floorYuan: number } } | null;
        if (!cancelled && r.ok && j?.suggestion) setQuoteAdvice(j.suggestion);
      } catch {
        /* 智囊不可用不阻断手填报价 */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [quoteForId, hall]);
  const [myQuoteStatus, setMyQuoteStatus] = useState<string | null>(null);
  // 批11 三维抽佣试算：大厅下发策略后报价窗/接单确认/卡面预计到手用同一纯函数试算（与结算快照分毫不差）
  const [commissionPolicy, setCommissionPolicy] = useState<CommissionPolicy | null>(null);
  const netPreviewFor = (d: DemandRow, amount: number) => hallNetPreviewFor(d, amount, commissionPolicy);
  const [locMsg, setLocMsg] = useState("");
  // 批11 接单雷达偏好（radius 0=全城；quiet 空=无免打扰）
  const [prefOpen, setPrefOpen] = useState(false);
  // 22A：筛选与接单雷达抽屉（类目/排序/距离/顺路 + 雷达偏好统一收纳，默认收起）
  const [filterOpen, setFilterOpen] = useState(false);
  const [prefRadius, setPrefRadius] = useState<string>("0");
  const [prefMinBudget, setPrefMinBudget] = useState("");
  const [prefQuiet, setPrefQuiet] = useState("");
  const [prefOnly, setPrefOnly] = useState(false);
  const [prefOnline, setPrefOnline] = useState(true);
  const [prefMsg, setPrefMsg] = useState("");
  const [prefBusy, setPrefBusy] = useState(false);
  const loadPrefs = useCallback(async () => {
    try {
      const r = await fetch("/api/profile");
      const j = (await r.json().catch(() => null)) as {
        user?: {
          accept_radius_km?: number | null; min_budget_yuan?: number | null;
          quiet_hours?: string | null; preferred_only?: boolean | null; is_online?: boolean | null;
        } | null;
      } | null;
      const u = j?.user;
      if (u) {
        setPrefRadius(String(u.accept_radius_km ?? 0));
        setPrefMinBudget(u.min_budget_yuan != null && Number(u.min_budget_yuan) > 0 ? String(u.min_budget_yuan) : "");
        setPrefQuiet(u.quiet_hours ?? "");
        setPrefOnly(u.preferred_only === true);
        setPrefOnline(u.is_online !== false);
      }
    } catch {
      /* 偏好加载失败保持默认，不阻断大厅 */
    }
  }, []);
  const savePrefs = async () => {
    setPrefBusy(true);
    setPrefMsg("");
    try {
      const r = await fetch("/api/profile", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          accept_radius_km: Number(prefRadius) || 0,
          min_budget_yuan: prefMinBudget.trim() === "" ? 0 : Number(prefMinBudget),
          quiet_hours: prefQuiet.trim() || null,
          preferred_only: prefOnly,
          is_online: prefOnline,
        }),
      });
      const j = (await r.json().catch(() => null)) as { error?: string } | null;
      if (!r.ok) {
        setPrefMsg(j?.error || "偏好保存失败，请检查格式");
        return;
      }
      setPrefMsg("接单雷达已更新，之后的精准推送将按新偏好过滤。");
      if (!prefOnline) setLocMsg("已暂停接单推送（雷达关闭），大厅手动接单不受影响。");
    } catch {
      setPrefMsg("偏好保存失败，请检查网络后重试");
    } finally {
      setPrefBusy(false);
    }
  };
  // 模块6 跨页未读：按合同聚合的聊天未读数（已接单列表角标）
  const [chatUnread, setChatUnread] = useState<Record<string, number>>({});
  const loadChatUnread = useCallback(async () => {
    if (!user?.id) return; // 会话未就绪不发请求（避免 401 污染控制台）
    try {
      const r = await fetch("/api/chat/unread");
      if (!r.ok) return;
      const j = (await r.json().catch(() => null)) as { unread?: Record<string, number> } | null;
      setChatUnread(j?.unread ?? {});
    } catch {
      /* 未读聚合失败不打扰大厅主链 */
    }
  }, [user?.id]);
  const [grabConfirmFor, setGrabConfirmFor] = useState<DemandRow | null>(null);
  const voice = useVoiceConversation();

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
    const gate = (hallJson as { viewerGate?: ViewerGate }).viewerGate;
    if (gate) setViewerGate(gate);
    const policy = (hallJson as { commissionPolicy?: CommissionPolicy | null }).commissionPolicy;
    if (policy) setCommissionPolicy(policy);
    if (Array.isArray(hallRows)) {
      setHall(hallRows as DemandRow[]);
      const map: Record<string, DomainFocusSummary | null> = {};
      const areaMap: Record<string, string> = {};
      for (const d of hallRows) {
        map[d.id] = d.focus ?? null;
        if (d.area) areaMap[d.id] = d.area;
      }
      setFocusByDemand(map);
      setAreaByDemand(areaMap);
    }
    if (contractData) setContracts(contractData as ContractRow[]);
    if (notes) setMatchNotes(notes as Array<{ id: string; title: string; content: string }>);
    void loadPrefs();
    setHallLoading(false);
  }, [user]);

  useEffect(() => {
    void (async () => {
      await loadAll();
      await loadChatUnread();
    })();
  }, [loadAll, loadChatUnread]);

  // demands 已摘出 realtime 发布（整行 WAL 载荷含精确坐标，见 20261231 迁移）：
  // 大厅靠 30s 可见轮询保鲜，合同/消息仍走 realtime 触发同轮 loadAll。
  useEffect(() => {
    const t = setInterval(() => {
      if (document.visibilityState === "visible") void loadAll();
    }, 30_000);
    return () => clearInterval(t);
  }, [loadAll]);

  // 13B 大厅实时：指派/状态变化秒级刷新（无需手动刷新），切后台回来自动补拉。
  useRealtimeSync({
    channelName: `hall:${user?.id ?? "anon"}`,
    subscriptions: [
      ...(user?.id
        ? [
            { table: "contracts", filter: `customer_id=eq.${user.id}` },
            { table: "contracts", filter: `provider_id=eq.${user.id}` },
            { table: "contract_messages", event: "INSERT" as const },
          ]
        : []),
    ],
    onChange: () => {
      void loadAll();
      void loadChatUnread();
    },
    enabled: !!user?.id,
  });

  // 事前防呆（第 5 批统一口径）：与本人已接订单时窗经唯一纯函数推导判重叠（startsAt-only 单同样参与）
  const slotConflict = (d: DemandRow): boolean => {
    const cand = deriveDemandWindow(d);
    if (!cand || !viewerGate?.bookedSlots?.length) return false;
    return viewerGate.bookedSlots.some((b) => {
      const w = deriveDemandWindow({ timeslot_start: b.start, timeslot_end: b.end });
      return w !== null && windowsOverlap(cand, w);
    });
  };

  const blockedReason = (d: DemandRow): string | null => {
    if (d.demander_id === user?.id) return null;
    if (viewerGate && !viewerGate.verified) return "需先完成实名认证";
    if (slotConflict(d)) return "与已有订单撞时段";
    if (d.riskHigh && viewerGate?.highRiskNoCert) return "需持证 · 尚未满足";
    return null;
  };

  const openQuoteForm = async (d: DemandRow) => {
    const next = quoteForId === d.id ? null : d.id;
    setQuoteForId(next);
    setMyQuoteStatus(null);
    if (next) {
      setQuoteAmountText(String(d.price ?? d.budget ?? ""));
      setQuoteMsgText("");
      if (d.quoteMode === "B") {
        try {
          const r = await fetch(`/api/demands/${d.id}/quotes`);
          const j = (await r.json().catch(() => null)) as { quotes?: Array<{ status: string; amount: number; message: string }> } | null;
          const mine = j?.quotes?.[0];
          if (mine) {
            setMyQuoteStatus(mine.status);
            setQuoteAmountText(String(mine.amount));
            setQuoteMsgText(mine.message ?? "");
          }
        } catch {
          /* 报价表单空态兜底 */
        }
      }
    }
  };

  const submitQuote = async (d: DemandRow) => {
    const amount = Number(quoteAmountText);
    if (!(amount > 0)) {
      setErrorMsg("请填写正确的报价金额（元）。");
      return;
    }
    setQuoteBusy(true);
    setErrorMsg("");
    try {
      if (d.quoteMode === "B") {
        const r = await fetch(`/api/demands/${d.id}/quotes`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ amount, message: quoteMsgText.trim() }),
        });
        const j = (await r.json().catch(() => ({}))) as { reason?: string; error?: string };
        if (!r.ok) {
          setErrorMsg(j.reason || j.error || "报价提交失败，请稍后再试。");
          return;
        }
        setMyQuoteStatus("pending");
        setErrorMsg("报价已提交，等待买家选定（期间可更新或撤回）。");
      } else {
        await grab(d, { amount, message: quoteMsgText.trim() });
      }
    } catch {
      setErrorMsg("报价提交失败，请检查网络后重试。");
    } finally {
      setQuoteBusy(false);
    }
  };

  const withdrawMyQuote = async (d: DemandRow) => {
    try {
      const r = await fetch(`/api/demands/${d.id}/quotes`);
      const j = (await r.json().catch(() => null)) as { quotes?: Array<{ id: string }> } | null;
      const qid = j?.quotes?.[0]?.id;
      if (!qid) return;
      const wr = await fetch(`/api/demands/${d.id}/quotes/${qid}/withdraw`, { method: "POST" });
      if (wr.ok) {
        setMyQuoteStatus("withdrawn");
        setErrorMsg("报价已撤回，可重新提交。");
      }
    } catch {
      /* 撤回失败静默，状态以服务端为准 */
    }
  };

  const setMyLocation = async () => {
    setLocMsg("");
    const p = await new WebGeoSrc().current().catch(() => null);
    if (!p) {
      setLocMsg("未取到当前位置（权限被拒或设备不支持），可稍后再试。");
      return;
    }
    try {
      const r = await fetch("/api/provider/location", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ latitude: p.lat, longitude: p.lng }),
      });
      if (!r.ok) throw new Error("save failed");
      setLocMsg("接单位置已更新，大厅将按真实距离排序。");
      void loadAll();
    } catch {
      setLocMsg("位置保存失败，请稍后再试。");
    }
  };

  const grab = async (d: DemandRow, quote?: { amount: number; message: string }) => {
    setErrorMsg("");
    setNeedsSkills(false);
    setNeedsVerif(false);
    setGrabbingId(d.id);
    try {
      const res = await fetch(`/api/demands/${d.id}/assign`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(quote ? { quoteAmount: quote.amount, quoteMessage: quote.message } : {}),
      });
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
        } else if (j.code === "TARGET_ONLY") {
          setErrorMsg(j.reason || "该单为定向邀约，保护期内仅受邀服务方可以接单。");
        } else if (j.code === "QUOTE_MODE_MULTI") {
          setErrorMsg("该单为多人报价比选，请用下方报价表单提交方案等待买家选定。");
          void openQuoteForm(d);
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
    if (c.fund_status === "HELD") return "服务进行中";
    if (c.negotiation_status === "DRAFT") {
      // 8A 角色分词：付款动作只有下单人能执行，服务方胶囊只说「待下单人付款」。
      return c.customer_id === user?.id ? "去付款到平台暂存" : "待下单人付款";
    }
    return FUND_STATUS_LABELS[c.fund_status ?? ""] ?? UNKNOWN_STATUS_LABEL;
  };

  const hallCats = useMemo(() => {
    const scenes = new Set<string>();
    for (const d of hall) {
      const scene = focusByDemand[d.id]?.scene ?? null;
      if (scene) scenes.add(scene);
    }
    return [...scenes];
  }, [hall, focusByDemand]);

  const filteredHall = useMemo(() => {
    const q = hallQuery.trim().toLowerCase();
    const rows = hall.filter((d) => {
      if (enrouteOnly && !d.enroute) return false;
      const focus = focusByDemand[d.id] ?? null;
      if (hallDist === "online") {
        if (!d.onlineOnly) return false;
      } else if (hallDist !== "all") {
        const maxKm = Number(hallDist);
        if (d.onlineOnly) return false;
        if (d.distanceKm == null || d.distanceKm > maxKm) return false;
      }
      if (hallCat !== "all" && focus?.scene !== hallCat) return false;
      const priceVal = Number(d.price ?? d.budget ?? 0);
      if (hallMinPrice != null && priceVal < hallMinPrice) return false;
      if (hallMaxPrice != null && priceVal > hallMaxPrice) return false;
      if (!q) return true;
      const area = areaByDemand[d.id] ?? "";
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
    } else if (hallSort === "distance") {
      rows.sort((a, b) => {
        const da = a.onlineOnly ? Number.POSITIVE_INFINITY : (a.distanceKm ?? Number.POSITIVE_INFINITY);
        const db = b.onlineOnly ? Number.POSITIVE_INFINITY : (b.distanceKm ?? Number.POSITIVE_INFINITY);
        return da - db;
      });
    }
    if (enrouteOnly) {
      // 顺路置顶排序：按距上一单距离升序
      rows.sort((a, b) => (a.enroute?.distanceKm ?? Number.POSITIVE_INFINITY) - (b.enroute?.distanceKm ?? Number.POSITIVE_INFINITY));
    }
    // 批20：家庭严选固定师傅单稳定置顶（组内相对顺序不变）
    const fixedFirst = rows.filter((d) => d.isHouseholdFixedForMe);
    if (fixedFirst.length > 0) {
      return [...fixedFirst, ...rows.filter((d) => !d.isHouseholdFixedForMe)];
    }
    return rows;
  }, [hall, hallCat, hallDist, hallQuery, hallSort, hallMinPrice, hallMaxPrice, focusByDemand, areaByDemand, enrouteOnly]);

  // 模块10 意图应用：解析结果同时落类目/价格/距离/排序/纯线上；无结构化命中回落纯关键词
  const applyHallIntent = useCallback(
    (text: string) => {
      const intent = parseHallVoiceIntent(text, hallCats);
      if (intent.category) setHallCat(intent.category);
      if (intent.minPrice != null) setHallMinPrice(intent.minPrice);
      if (intent.maxPrice != null) setHallMaxPrice(intent.maxPrice);
      if (intent.onlineOnly) setHallDist("online");
      else if (intent.distanceKm != null) {
        const pick = (["3", "5", "10"] as const).find((v) => Number(v) >= (intent.distanceKm ?? 0));
        if (pick) setHallDist(pick);
      }
      if (intent.sortByDistance) setHallSort("distance");
      setHallQuery(intent.query || (intent.category || intent.minPrice != null || intent.onlineOnly || intent.distanceKm != null ? "" : text));
      return intent;
    },
    [hallCats],
  );

  return (
    <div className="space-y-8">
      {!ordersOnly && user?.id && <OnboardingChecklist userId={user.id} />}
      {!ordersOnly && (
      <>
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
        <div className="rounded-2xl bg-red-50 px-4 py-3 text-sm text-red-800">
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

      {/* 批14 大厅/档期标签切换 */}
      <div className="flex flex-wrap gap-2" data-testid="provider-view-tabs" role="tablist" aria-label="服务方视图">
        <button
          type="button"
          role="tab"
          aria-selected={providerTab === "hall"}
          data-testid="provider-hall-tab"
          onClick={() => setProviderTab("hall")}
          className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-full px-4 text-sm font-bold shadow-sm active:scale-[0.98] ${providerTab === "hall" ? "bg-[var(--color-duo-green)] text-neutral-900" : "border border-[var(--color-duo-swan)] bg-white text-[var(--color-duo-wolf)]"}`}
        >
          <LayoutGrid className="size-4" aria-hidden="true" />
          需求大厅
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={providerTab === "schedule"}
          data-testid="provider-schedule-tab"
          onClick={() => setProviderTab("schedule")}
          className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-full px-4 text-sm font-bold shadow-sm active:scale-[0.98] ${providerTab === "schedule" ? "bg-[var(--color-duo-green)] text-neutral-900" : "border border-[var(--color-duo-swan)] bg-white text-[var(--color-duo-wolf)]"}`}
        >
          <CalendarDays className="size-4" aria-hidden="true" />
          我的档期
        </button>
      </div>

      {providerTab === "schedule" ? (
        <ScheduleWeek userId={user?.id ?? ""} />
      ) : (
        <>
      <section>
        <h2 className="text-lg font-bold text-[var(--color-duo-eel)]">需求大厅（可接单）</h2>
        <p className="mt-1 text-sm text-[var(--color-duo-wolf)]">点【立即接单】即确认接下这单；接单要点源自下单人要约，AI 只是辅助整理成协议，跳到协议页与下单人确认后付款到平台暂存。</p>
        <HallPerfSprintStrip />
        {/* 22A 一条吸顶筛选栏：定位状态 + 搜索/语音 + 筛选与雷达抽屉 + 列表/地图切换 */}
        <div className="sticky top-16 z-30 mt-3 rounded-2xl border border-[var(--color-duo-swan)] bg-white/85 p-2 shadow-sm backdrop-blur-xl" data-testid="hall-filter-bar">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs text-[var(--color-duo-wolf)]" data-testid="hall-location-bar">
              <span className={`h-2 w-2 rounded-full ${viewerGate?.hasLocation ? "bg-[var(--color-duo-green)]" : "bg-amber-400"}`} aria-hidden="true" />
              {viewerGate?.hasLocation ? "已设接单位置" : "未设位置"}
              {!viewerGate?.hasLocation && (
                <button
                  type="button"
                  onClick={() => void setMyLocation()}
                  className="inline-flex min-h-[36px] items-center rounded-full bg-[var(--color-duo-blue-mist)] px-2.5 text-xs font-bold text-[var(--color-duo-blue-ink)] hover:brightness-105"
                >
                  <MapPin className="mr-1 inline size-4" aria-hidden="true" />一键定位
                </button>
              )}
            </span>
            <input
              value={hallQuery}
              onChange={(e) => setHallQuery(e.target.value)}
              onBlur={() => { if (hallQuery.trim()) applyHallIntent(hallQuery); }}
              placeholder="搜标题 / 地点 / 关键词"
              aria-label="搜索大厅需求"
              className="min-h-[44px] min-w-0 flex-1 rounded-full border border-[var(--color-duo-swan)] bg-white px-3.5 text-base text-[var(--color-duo-eel)] shadow-sm focus:border-[var(--color-duo-blue)] focus:outline-none sm:max-w-64"
            />
            <button
              type="button"
              aria-label="语音筛单"
              title="说出关键词自动筛选"
              aria-pressed={voice.listening}
              data-testid="hall-voice-filter"
              onClick={() => {
                if (voice.listening) {
                  voice.stopListening();
                  return;
                }
                voice.stopSpeaking();
                void voice.startListening({
                  onText: (t) => {
                    applyHallIntent(t);
                  },
                  onError: (m) => setErrorMsg(m),
                });
              }}
              className={`flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-full ${voice.listening ? "voice-listening bg-[var(--color-duo-green)]" : "bg-[var(--color-duo-blue-mist)]"}`}
            >
              <Mic className="size-5" aria-hidden="true" />
            </button>
            <button
              type="button"
              data-testid="hall-filter-toggle"
              aria-expanded={filterOpen}
              onClick={() => setFilterOpen((v) => !v)}
              className={`inline-flex min-h-[44px] items-center gap-1 rounded-full px-3.5 text-xs font-bold shadow-sm ${filterOpen ? "bg-[var(--color-duo-eel)] text-white" : "border border-[var(--color-duo-swan)] bg-white text-[var(--color-duo-eel)] hover:bg-[var(--color-duo-polar)]"}`}
            >
              <SlidersHorizontal className="size-4" aria-hidden="true" />筛选与接单雷达 {filterOpen ? "▾" : "▸"}
              {!prefOnline && <span className="rounded-full bg-amber-100 px-1.5 py-0.5 text-[10px] text-amber-800">推送已关</span>}
            </button>
            <span className="ml-auto flex gap-1.5" role="group" aria-label="视图切换">
              <button
                type="button"
                aria-pressed={viewMode === "list"}
                data-testid="hall-view-list"
                onClick={() => setViewMode("list")}
                className={`inline-flex min-h-[44px] items-center rounded-full px-3 text-xs font-bold ${viewMode === "list" ? "bg-[var(--color-duo-eel)] text-white" : "border border-[var(--color-duo-swan)] bg-white text-[var(--color-duo-wolf)]"}`}
              >
                <LayoutGrid className="mr-1 inline size-4" aria-hidden="true" />列表
              </button>
              <button
                type="button"
                aria-pressed={viewMode === "map"}
                data-testid="hall-view-map"
                onClick={() => setViewMode("map")}
                className={`inline-flex min-h-[44px] items-center rounded-full px-3 text-xs font-bold ${viewMode === "map" ? "bg-[var(--color-duo-eel)] text-white" : "border border-[var(--color-duo-swan)] bg-white text-[var(--color-duo-wolf)]"}`}
              >
                <MapIcon className="mr-1 inline size-4" aria-hidden="true" />地图
              </button>
            </span>
          </div>
          {locMsg && <p className="mt-1.5 text-xs text-[var(--color-duo-blue-ink)]" role="status">{locMsg}</p>}
          {filterOpen && (
            <div className="mt-2 space-y-3 border-t border-[var(--color-duo-swan)] pt-3" data-testid="hall-filter-drawer">
              <div className="flex flex-wrap gap-2" data-testid="hall-filters">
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
                  onChange={(e) => setHallSort(e.target.value as "new" | "budget" | "time" | "distance")}
                  aria-label="排序方式"
                  className="min-h-[44px] rounded-full border border-[var(--color-duo-swan)] bg-white px-3 text-sm text-[var(--color-duo-eel)] shadow-sm"
                >
                  <option value="new">最新发布</option>
                  <option value="budget">预算从高到低</option>
                  <option value="time">约定时间最近</option>
                  <option value="distance">离我最近</option>
                </select>
                <select
                  value={hallDist}
                  onChange={(e) => setHallDist(e.target.value as typeof hallDist)}
                  aria-label="按距离筛选"
                  data-testid="hall-dist-filter"
                  className="min-h-[44px] rounded-full border border-[var(--color-duo-swan)] bg-white px-3 text-sm text-[var(--color-duo-eel)] shadow-sm"
                >
                  <option value="all">全部距离</option>
                  <option value="3">3km 内</option>
                  <option value="5">5km 内</option>
                  <option value="10">10km 内</option>
                  <option value="online">纯线上</option>
                </select>
                <button
                  type="button"
                  aria-pressed={enrouteOnly}
                  data-testid="enroute-only-toggle"
                  onClick={() => setEnrouteOnly((v) => !v)}
                  className={`inline-flex min-h-[44px] items-center rounded-full px-3 text-sm font-bold shadow-sm ${
                    enrouteOnly
                      ? "bg-[var(--color-duo-green)] text-neutral-900"
                      : "border border-[var(--color-duo-swan)] bg-white text-[var(--color-duo-wolf)]"
                  }`}
                >
                  仅看顺路好单{enrouteOnly ? " ✓" : ""}
                </button>
              </div>
              {/* 批11 接单雷达偏好：半径/最低预算/免打扰/仅擅长/在线开关，推送前过滤生效（22A 收进筛选抽屉） */}
              <div className="rounded-2xl border border-[var(--color-duo-swan)] bg-white p-3 shadow-sm" data-testid="pref-radar-panel">
                <button
                  type="button"
                  aria-expanded={prefOpen}
                  data-testid="pref-radar-toggle"
                  onClick={() => setPrefOpen((v) => !v)}
                  className="inline-flex min-h-[44px] items-center gap-1 rounded-full bg-[var(--color-duo-blue-mist)] px-3.5 text-xs font-bold text-[var(--color-duo-blue-ink)]"
                >
                  <SlidersHorizontal className="size-4" aria-hidden="true" />接单雷达偏好 {prefOpen ? "▾" : "▸"}
                  {!prefOnline && <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] text-amber-800">推送已关</span>}
                </button>
                {prefOpen && (
                  <div className="mt-3 grid gap-3 sm:grid-cols-2" data-testid="pref-radar-form">
                    <div>
                      <label htmlFor="pref-radius" className="block text-xs font-bold text-[var(--color-duo-wolf)]">接单半径</label>
                      <select
                        id="pref-radius"
                        data-testid="pref-radius"
                        value={prefRadius}
                        onChange={(e) => setPrefRadius(e.target.value)}
                        className="mt-1 min-h-[44px] w-full rounded-2xl border border-[var(--color-duo-swan)] bg-white px-3 text-base text-[var(--color-duo-eel)]"
                      >
                        <option value="3">3 公里</option>
                        <option value="5">5 公里</option>
                        <option value="10">10 公里</option>
                        <option value="20">20 公里</option>
                        <option value="0">全城（不限）</option>
                      </select>
                    </div>
                    <div>
                      <label htmlFor="pref-min-budget" className="block text-xs font-bold text-[var(--color-duo-wolf)]">最低接单预算（元，留空=不限）</label>
                      <input
                        id="pref-min-budget"
                        data-testid="pref-min-budget"
                        inputMode="decimal"
                        value={prefMinBudget}
                        onChange={(e) => setPrefMinBudget(e.target.value)}
                        placeholder="如 200"
                        className="mt-1 min-h-[44px] w-full rounded-2xl border border-[var(--color-duo-swan)] bg-white px-3 text-base text-[var(--color-duo-eel)]"
                      />
                    </div>
                    <div>
                      <label htmlFor="pref-quiet" className="block text-xs font-bold text-[var(--color-duo-wolf)]">免打扰时段（HH:MM-HH:MM，留空=无）</label>
                      <input
                        id="pref-quiet"
                        data-testid="pref-quiet-hours"
                        value={prefQuiet}
                        onChange={(e) => setPrefQuiet(e.target.value)}
                        placeholder="如 23:00-07:00"
                        className="mt-1 min-h-[44px] w-full rounded-2xl border border-[var(--color-duo-swan)] bg-white px-3 text-base text-[var(--color-duo-eel)]"
                      />
                    </div>
                    <div className="flex flex-col gap-2 pt-1">
                      <label className="inline-flex min-h-[44px] items-center gap-2 text-sm font-medium text-[var(--color-duo-eel)]">
                        <input type="checkbox" data-testid="pref-preferred-only" checked={prefOnly} onChange={(e) => setPrefOnly(e.target.checked)} className="size-4" />
                        仅推送擅长标签的单
                      </label>
                      <label className="inline-flex min-h-[44px] items-center gap-2 text-sm font-medium text-[var(--color-duo-eel)]">
                        <input type="checkbox" data-testid="pref-online" checked={prefOnline} onChange={(e) => setPrefOnline(e.target.checked)} className="size-4" />
                        开启接单推送（关=静默不推）
                      </label>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 sm:col-span-2">
                      <button
                        type="button"
                        data-testid="pref-save"
                        disabled={prefBusy}
                        onClick={() => void savePrefs()}
                        className="inline-flex min-h-[44px] items-center rounded-full bg-[var(--color-duo-green)] px-4 text-sm font-bold text-neutral-900 disabled:opacity-50"
                      >
                        {prefBusy ? "保存中…" : "保存雷达偏好"}
                      </button>
                      {prefMsg && <span className="text-xs text-[var(--color-duo-blue-ink)]" role="status">{prefMsg}</span>}
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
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
          <div className="mt-3">
            <DuoEmpty
              icon={Inbox}
              desc="大厅暂时没有开放中的需求，等别人发单后这里会出现。"
              action="去完善技能档案"
              onAction={() => router.push("/workspace/skills")}
              testId="hall-empty"
              launchTestId="hall-empty-action"
            />
          </div>
        ) : null}
        {hall.length > 0 && filteredHall.length === 0 && (
          <p className="mt-3 text-sm text-[var(--color-duo-wolf)]">
            没有符合筛选条件的需求，换个关键词或类目试试。
            <button type="button" onClick={() => { setHallQuery(""); setHallCat("all"); setHallMinPrice(null); setHallMaxPrice(null); setHallDist("all"); setHallSort("new"); }} className="ml-1 font-medium text-[var(--color-duo-blue-ink)] underline">
              清除筛选
            </button>
          </p>
        )}
        {viewMode === "map" ? (
          <div className="mt-3" data-testid="hall-map-view">
            <div className="h-[420px] overflow-hidden rounded-3xl border border-[var(--color-duo-swan)] shadow-sm">
              <MapViewLazy
                className="h-full w-full"
                dots={filteredHall.map((d) => ({
                  id: d.id,
                  position:
                    d.publicLat != null && d.publicLng != null
                      ? { lat: d.publicLat, lng: d.publicLng }
                      : geoFromName(areaByDemand[d.id] ?? d.title, { lat: 30.5728, lng: 104.0668 }),
                  hot: d.onlineOnly ? 0 : 2,
                  category: d.title,
                }))}
                onDotClick={(id) => {
                  setViewMode("list");
                  setExpandedId(id);
                  setTimeout(() => document.getElementById(`hall-card-${id}`)?.scrollIntoView({ behavior: "smooth", block: "center" }), 350);
                }}
              />
            </div>
            <p className="mt-1.5 text-[11px] text-[var(--color-duo-wolf)]">点位为脱敏商圈附近位置（保护买家精确门牌）；点任意点位回列表查看该单详情。</p>
          </div>
        ) : (
        <div className="mt-3 space-y-3">
          {filteredHall.map((d) => {
            const mine = d.demander_id === user?.id;
            const focus = focusByDemand[d.id] ?? null;
            const blocked = mine ? null : blockedReason(d);
            const cardArea = hallCardArea(d, areaByDemand);
            return (
              <div key={d.id} id={`hall-card-${d.id}`} className="duo-rise flex flex-wrap items-center gap-3 rounded-3xl border border-[var(--color-duo-swan)]/70 bg-white px-4 py-3 shadow-[0_2px_16px_rgba(15,23,42,0.04)]">
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium text-[var(--color-duo-eel)]">
                    {d.title}
                    {/* 22A L1 单徽互斥：定向邀约 &gt; 家庭严选 &gt; 顺路好单，只显最高优先级一枚 */}
                    {d.isTargetedForMe && d.targetProtected ? (
                      <span className="ml-2 inline-flex items-center gap-0.5 rounded-full bg-amber-400 px-2 py-0.5 align-middle text-[11px] font-bold text-neutral-900" data-testid="hall-target-badge"><Target className="size-3.5" aria-hidden="true" />定向邀约</span>
                    ) : d.isHouseholdFixedForMe ? (
                      <span className="ml-2 inline-flex items-center gap-0.5 rounded-full bg-[var(--color-duo-green)] px-2 py-0.5 align-middle text-[11px] font-bold text-neutral-900" data-testid={`hall-household-fixed-badge-${d.id}`}>★ 家庭严选优先</span>
                    ) : d.enroute ? (
                      <span className="ml-2 inline-flex items-center gap-0.5 rounded-full bg-amber-400 px-2 py-0.5 align-middle text-[11px] font-black text-neutral-900" data-testid={`hall-enroute-badge-${d.id}`}>{d.enroute.label}</span>
                    ) : null}
                  </div>
                  <div className="mt-0.5 line-clamp-2 text-xs text-[var(--color-duo-wolf)]">{d.description ?? ""}</div>
                  <HallTaboosBadge taboos={d.householdTaboos} demandId={d.id} />
                  {/* 22A L2 标签截断：场景 + 最多 2 标签，其余收成 +n；关注点明细进展开区 */}
                  {focus && (focus.scene || focus.tags.length > 0) && (
                    <div className="mt-1 flex flex-wrap items-center gap-1.5">
                      {focus.scene && (
                        <span className="rounded-full bg-[var(--color-duo-green)] px-2 py-0.5 text-[11px] font-bold text-neutral-900">{focus.scene}</span>
                      )}
                      {focus.tags.slice(0, 2).map((t) => (
                        <span key={t} className="rounded-full bg-[var(--color-duo-blue-mist)] px-2 py-0.5 text-[11px] font-medium text-[var(--color-duo-blue-ink)]">{t}</span>
                      ))}
                      {focus.tags.length > 2 && (
                        <span className="text-[11px] font-bold text-[var(--color-duo-wolf)]">+{focus.tags.length - 2}</span>
                      )}
                    </div>
                  )}
                  <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
                    {(d.price ?? d.budget) != null && (<span className="text-base font-black text-[var(--color-duo-green-ink)]" data-testid="hall-net-preview">{(d as { allowProviderQuote?: boolean }).allowProviderQuote ? "预计到手（按预算试算）" : "预计到手"} ¥{netPreviewFor(d, Number(d.price ?? d.budget ?? 0)).net}</span>)}
                    <span className="text-xs text-[var(--color-duo-wolf)]">{DEMAND_STATUS_LABELS[d.status] ?? UNKNOWN_STATUS_LABEL}{(d.price ?? d.budget) != null && <> · 下单人预算 ¥{d.price ?? d.budget}（参考）</>}{d.timeslot_start && <> · 约定 {friendlyTime(d.timeslot_start)}</>}</span>
                  </div>
                  <div className="mt-0.5 text-xs text-[var(--color-duo-wolf)]">
                    {d.onlineOnly ? (<span className="inline-flex items-center gap-1 font-bold text-[var(--color-duo-blue-ink)]"><Monitor className="size-3.5" aria-hidden="true" />纯线上 · 不限距离</span>) : d.distanceKm != null ? (<span className="font-bold text-[var(--color-duo-blue-ink)]">距您 {d.distanceKm} km · {cardArea}</span>) : (<span className="font-bold text-[var(--color-duo-blue-ink)]">{cardArea}</span>)}
                    {(d as { allowProviderQuote?: boolean }).allowProviderQuote && (<span className="ml-1 rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-800">支持师傅报价</span>)}
                  </div>
                  {/* 模块2 事前防呆：实名/持证/撞时段在点单前直观预亮 */}
                  {(viewerGate || d.riskHigh || slotConflict(d)) && (
                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5" data-testid="hall-preflight">
                      {viewerGate && !viewerGate.verified && (
                        <Link
                          href={`/verification?next=${encodeURIComponent(typeof window !== "undefined" ? `${window.location.pathname}${window.location.search}` : "/?view=provider")}`}
                          className="rounded-full bg-red-50 px-2.5 py-1 text-[11px] font-bold text-red-700 underline"
                        >
                          需实名（去认证）
                        </Link>
                      )}
                      {d.riskHigh && viewerGate?.highRiskNoCert && (
                        <Link href="/workspace/skills" className="rounded-full bg-amber-100 px-2.5 py-1 text-[11px] font-bold text-amber-800 underline">
                          需补充资质才可接（点击补证）
                        </Link>
                      )}
                      {d.riskHigh && viewerGate && !viewerGate.highRiskNoCert && (
                        <span className="rounded-full bg-[var(--color-duo-green)]/15 px-2.5 py-1 text-[11px] font-bold text-[var(--color-duo-green-ink)]">
                          需持证 · 您已满足 ✓
                        </span>
                      )}
                      {slotConflict(d) && (
                        <span className="rounded-full bg-red-50 px-2.5 py-1 text-[11px] font-bold text-red-700">
                          <TriangleAlert className="mr-0.5 inline size-3.5" aria-hidden="true" />与您已有订单撞时段
                        </span>
                      )}
                    </div>
                  )}
                  {/* 22A 卡面只留展开钮；下单人名片/听一听/关注点/匹配标签全部收入展开区 */}
                  <div className="mt-2 flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => setExpandedId((v) => (v === d.id ? null : d.id))}
                      aria-expanded={expandedId === d.id}
                      className="inline-flex min-h-[44px] items-center rounded-full border border-[var(--color-duo-blue)] bg-white px-3.5 py-1.5 text-xs font-medium text-[var(--color-duo-blue-ink)] shadow-sm hover:bg-[var(--color-duo-blue-mist)]"
                    >
                      <Sparkles className="mr-1 inline size-4" aria-hidden="true" />{expandedId === d.id ? "收起要点" : "AI 读单要点"}
                    </button>
                  </div>
                  {expandedId === d.id && (
                    <div className="duo-rise mt-2 rounded-2xl bg-[var(--color-duo-blue-mist)] px-3 py-2 text-xs leading-5 text-[var(--color-duo-blue-ink)]">
                      <div className="flex flex-wrap items-center gap-2">
                        {d.demander && (
                          <button
                            type="button"
                            data-testid="hall-demander-trust"
                            onClick={() => setTrustUserId(d.demander!.id)}
                            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full border border-[var(--color-duo-swan)] bg-white px-2.5 py-1 text-xs font-medium text-[var(--color-duo-eel)] shadow-sm hover:border-[var(--color-duo-blue)]"
                          >
                            <AvatarPreset preset={d.demander.avatarPreset} label={d.demander.displayName} size={22} />
                            下单人：{d.demander.displayName}
                            {d.demander.verified && <span className="inline-flex items-center gap-0.5 text-[var(--color-duo-green-ink)]"><ShieldCheck className="size-3.5" aria-hidden="true" />实名</span>}
                            <span className="text-[var(--color-duo-wolf)]">信用 {d.demander.creditScore}</span>
                          </button>
                        )}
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
                          {speakingId === d.id ? (
                            <span className="inline-flex items-center gap-1"><Square className="size-4" aria-hidden="true" />停止播报</span>
                          ) : (
                            <span className="inline-flex items-center gap-1"><Volume2 className="size-4" aria-hidden="true" />听一听要点</span>
                          )}
                        </button>
                        {d.matchLabel && (
                          <span className="rounded-full bg-[var(--color-duo-green)]/15 px-2 py-0.5 text-[11px] font-bold text-[var(--color-duo-green-ink)]">{d.matchLabel}</span>
                        )}
                      </div>
                      <p className="mt-2">{buildDemandReadingText(d, focus)}</p>
                      {focus && focus.values.length > 0 && (
                        <p className="mt-1">关注点：{focus.values.join(" · ")}</p>
                      )}
                      {focus && focus.tags.length > 2 && (
                        <p className="mt-1">全部标签：{focus.tags.join(" · ")}</p>
                      )}
                      {focus && focus.thumbs.length > 0 && (
                        <div className="mt-2 flex flex-wrap gap-2" data-testid="hall-photo-thumbs">
                          {focus.thumbs.map((u, i) => (
                            // eslint-disable-next-line @next/next/no-img-element -- 发单现场缩略图 dataURL/公开图
                            <img key={i} src={u} alt="下单人现场照片" className="h-24 w-24 rounded-2xl object-cover shadow-sm" />
                          ))}
                        </div>
                      )}
                      {focus && focus.photoFacts.length > 0 && (
                        <p className="mt-1.5" data-testid="hall-photo-facts">现场识图：{focus.photoFacts.join("；")}</p>
                      )}
                    </div>
                  )}
                </div>
                <div className="flex flex-col items-stretch gap-2">
                  <HallWaveDeclineButton demandId={d.id} isWave1Candidate={d.isWave1Candidate} hasDeclinedWave1={d.hasDeclinedWave1} />
                  {d.quoteMode === "B" ? (
                    <button
                      disabled={mine || !!blocked || quoteBusy}
                      title={blocked ?? undefined}
                      onClick={() => void openQuoteForm(d)}
                      data-testid="hall-quote-b-btn"
                      className="inline-flex min-h-[44px] items-center rounded-full bg-amber-600 px-4 py-1.5 text-sm font-bold text-white hover:bg-amber-700 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {mine ? "不可接自己单" : (blocked ?? "提交报价方案")}
                    </button>
                  ) : (d.quoteMode === "A2" || d.allowProviderQuote) ? (
                    <button
                      disabled={mine || !!blocked || quoteBusy}
                      title={blocked ?? undefined}
                      onClick={() => void openQuoteForm(d)}
                      data-testid="hall-quote-a2-btn"
                      className="inline-flex min-h-[44px] items-center rounded-full bg-amber-600 px-4 py-1.5 text-sm font-bold text-white hover:bg-amber-700 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {mine ? "不可接自己单" : (blocked ?? "我要报价接单")}
                    </button>
                  ) : (
                    <button
                      disabled={mine || !!blocked || grabbingId === d.id}
                      title={blocked ?? undefined}
                      onClick={() => setGrabConfirmFor(d)}
                      data-testid="hall-grab-btn"
                      className="inline-flex min-h-[44px] items-center rounded-full bg-[var(--color-duo-eel)] px-4 py-1.5 text-sm font-medium text-white hover:bg-[var(--color-duo-wolf)] disabled:cursor-not-allowed disabled:opacity-50 active:scale-[0.98]"
                    >
                      {mine ? "不可接自己单" : blocked ? blocked : grabbingId === d.id ? "AI 正在生成智能协议…" : "立即接单（AI 生成智能协议）"}
                    </button>
                  )}
                  {quoteForId === d.id && (
                    <div className="w-64 space-y-2 rounded-2xl border border-[var(--color-duo-swan)] bg-[var(--color-duo-polar)] p-3 sm:w-72" data-testid="quote-form">
                      <input
                        aria-label="报价金额（元）"
                        data-testid="quote-amount-input"
                        inputMode="decimal"
                        value={quoteAmountText}
                        onChange={(e) => setQuoteAmountText(e.target.value.replace(/[^\d.]/g, ""))}
                        placeholder="报价金额（元）"
                        className="min-h-[44px] w-full rounded-2xl border border-[var(--color-duo-swan)] bg-white px-3 text-base text-[var(--color-duo-eel)] outline-none focus:border-[var(--color-duo-blue)]"
                      />
                      {quoteAdvice && (
                        <div className="rounded-2xl bg-[var(--color-duo-blue-mist)] px-3 py-2 text-xs leading-5 text-[var(--color-duo-blue-ink)]" data-testid="quote-ai-advice">
                          <span>
                            <Bot className="mr-1 inline size-3.5" aria-hidden="true" />AI 建议报价区间 ¥{quoteAdvice.minYuan}–¥{quoteAdvice.maxYuan}（建议价 ¥{quoteAdvice.recommendedYuan} · 平台地板 ¥{quoteAdvice.floorYuan}）
                          </span>
                          <button
                            type="button"
                            data-testid="quote-ai-adopt"
                            onClick={() => setQuoteAmountText(String(quoteAdvice.recommendedYuan))}
                            className="ml-1.5 inline-flex min-h-[32px] items-center rounded-full bg-[var(--color-duo-blue)] px-3 font-bold text-white"
                          >
                            一键采用
                          </button>
                        </div>
                      )}
                      {Number(quoteAmountText) > 0 && (
                        <p className="text-xs font-bold text-[var(--color-duo-green-ink)]" data-testid="quote-net-preview">
                          扣除平台服务费 {formatYuan(netPreviewFor(d, Number(quoteAmountText)).fee)}（约 {Math.round(netPreviewFor(d, Number(quoteAmountText)).rate * 1000) / 10}%）后，您预计实得 {formatYuan(netPreviewFor(d, Number(quoteAmountText)).net)}
                        </p>
                      )}
                      <input
                        aria-label="报价说明"
                        data-testid="quote-message-input"
                        value={quoteMsgText}
                        onChange={(e) => setQuoteMsgText(e.target.value)}
                        placeholder="方案说明（工期/材料/优势）"
                        className="min-h-[44px] w-full rounded-2xl border border-[var(--color-duo-swan)] bg-white px-3 text-base text-[var(--color-duo-eel)] outline-none focus:border-[var(--color-duo-blue)]"
                      />
                      <button
                        type="button"
                        data-testid="quote-ai-write"
                        disabled={quoteWriteBusy}
                        onClick={() => {
                          setQuoteWriteBusy(true);
                          void (async () => {
                            try {
                              const r = await fetch("/api/provider/quote-advice", {
                                method: "POST",
                                headers: { "content-type": "application/json" },
                                body: JSON.stringify({ demandId: d.id, distanceKm: d.distanceKm ?? undefined }),
                              });
                              const j = (await r.json().catch(() => null)) as { message?: string } | null;
                              if (r.ok && j?.message) setQuoteMsgText(j.message);
                              else setErrorMsg("AI 帮写失败，请手填方案说明");
                            } catch {
                              setErrorMsg("AI 帮写失败，请手填方案说明");
                            } finally {
                              setQuoteWriteBusy(false);
                            }
                          })();
                        }}
                        className="inline-flex min-h-[36px] items-center rounded-full bg-[var(--color-duo-blue-mist)] px-3 text-xs font-bold text-[var(--color-duo-blue-ink)] disabled:opacity-50"
                      >
                        {quoteWriteBusy ? "AI 撰写中…" : (<span className="inline-flex items-center gap-1"><Sparkles className="size-3.5" aria-hidden="true" />AI 帮写专业接单方案</span>)}
                      </button>
                      <div className="flex flex-wrap gap-1.5">
                        <button
                          type="button"
                          data-testid="quote-submit"
                          disabled={quoteBusy}
                          onClick={() => void submitQuote(d)}
                          className="inline-flex min-h-[44px] items-center rounded-full bg-[var(--color-duo-green)] px-4 text-sm font-bold text-neutral-900 shadow-sm hover:brightness-105 disabled:opacity-50"
                        >
                          {quoteBusy ? "提交中…" : d.quoteMode === "B" ? "提交报价" : "报价并接单（待买家确认）"}
                        </button>
                        {d.quoteMode === "B" && myQuoteStatus === "pending" && (
                          <button
                            type="button"
                            onClick={() => void withdrawMyQuote(d)}
                            className="inline-flex min-h-[44px] items-center rounded-full border border-red-300 bg-white px-3 text-xs font-bold text-red-700 hover:bg-red-50"
                          >
                            撤回报价
                          </button>
                        )}
                      </div>
                      {d.quoteMode === "B" && myQuoteStatus && (
                        <p className="text-[11px] text-[var(--color-duo-wolf)]">
                          当前报价状态：{myQuoteStatus === "pending" ? "待买家选定（可更新或撤回）" : myQuoteStatus === "withdrawn" ? "已撤回（可重新提交）" : myQuoteStatus}
                        </p>
                      )}
                      {d.quoteMode === "A2" && (
                        <p className="text-[11px] leading-4 text-[var(--color-duo-wolf)]">将按您的报价生成待确认合同，买家确认后锁付；拒绝则合同作废、单子回大厅。</p>
                      )}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
        )}
      </section>
        </>
      )}

      </>
      )}

      <section>
        <h2 className="text-lg font-bold text-[var(--color-duo-eel)]">我参与的合同</h2>
        {hallLoading ? (
          <div className="mt-3">
            <ListSkeleton rows={1} />
          </div>
        ) : contracts.length === 0 ? (
          <div className="mt-2">
            <DuoEmpty
              icon={FileText}
              desc="还没有参与任何合同，去大厅接一单试试。"
              action="先去发布第一单"
              onAction={() => setView("demander")}
              testId="provider-contracts-empty"
              launchTestId="provider-contracts-empty-action"
            />
          </div>
        ) : null}
        <div className="mt-3 space-y-3">
          {contracts.map((c) => (
            <div key={c.id} className="flex flex-wrap items-center gap-3 rounded-2xl border border-[var(--color-duo-swan)] bg-white px-4 py-3 shadow-sm">
              <div className="min-w-0 flex-1">
                <div className="text-sm font-medium text-[var(--color-duo-eel)]">
                  合同 ¥{c.amount ?? "—"}
                  <span className="ml-2 rounded-full bg-[var(--color-duo-polar)] px-2 py-0.5 text-xs text-[var(--color-duo-wolf)]">{todoLabel(c)}</span>
                  {(chatUnread[c.id] ?? 0) > 0 && (
                    <span className="ml-1.5 inline-flex items-center rounded-full bg-red-600 px-2 py-0.5 text-[11px] font-bold text-white" data-testid="provider-unread-badge">
                      <MessageCircle className="mr-0.5 inline size-3.5" aria-hidden="true" />{chatUnread[c.id]} 条未读
                    </span>
                  )}
                </div>
                <div className="mt-0.5 text-xs text-[var(--color-duo-wolf)]">
                  {FUND_STATUS_LABELS[c.fund_status ?? ""] ?? UNKNOWN_STATUS_LABEL}
                  {" · "}
                  {NEGOTIATION_LABELS[c.negotiation_status ?? "NONE"] ?? UNKNOWN_STATUS_LABEL}
                  {" · "}
                  {c.customer_id === user?.id ? "我是下单人" : "我是服务方"}
                </div>
              </div>
              <Link
                href={`/workspace/contracts/${c.id}?chat=open`}
                className="rounded-full bg-[var(--color-duo-eel)] px-4 py-1.5 text-sm font-medium text-white hover:bg-[var(--color-duo-wolf)]"
              >
                打开智能协议
              </Link>
            </div>
          ))}
        </div>
      </section>

      {ordersOnly && <RecurringPlans />}

      {/* 模块3 接单前确认摘要：抽佣与预计净得透明后再建约 */}
      <ConfirmDialog
        open={grabConfirmFor !== null}
        title="确认接单并生成协议"
        confirmLabel="确认接单并生成协议"
        busy={grabbingId === grabConfirmFor?.id}
        onCancel={() => setGrabConfirmFor(null)}
        onConfirm={() => {
          const d = grabConfirmFor;
          setGrabConfirmFor(null);
          if (d) void grab(d);
        }}
        body={
          grabConfirmFor ? (
            <div className="space-y-1.5 text-sm leading-6" data-testid="grab-summary">
              <p><span className="font-bold text-[var(--color-duo-eel)]">交付概要：</span>{grabConfirmFor.title}{grabConfirmFor.description ? ` — ${grabConfirmFor.description.slice(0, 60)}` : ""}</p>
              <p><span className="font-bold text-[var(--color-duo-eel)]">区域：</span>{grabConfirmFor.area ?? "见详情（接单后解锁精确门牌）"}</p>
              <p><span className="font-bold text-[var(--color-duo-eel)]">时间：</span>{grabConfirmFor.timeslot_start ? friendlyTime(grabConfirmFor.timeslot_start) : "待双方约定"}</p>
              <p><span className="font-bold text-[var(--color-duo-eel)]">订单总价：</span>¥{Number(grabConfirmFor.price ?? grabConfirmFor.budget ?? 0)}</p>
              <p data-testid="grab-net-preview">
                <span className="font-bold text-[var(--color-duo-eel)]">平台抽佣：</span>{formatYuan(netPreviewFor(grabConfirmFor, Number(grabConfirmFor.price ?? grabConfirmFor.budget ?? 0)).fee)}（约 {Math.round(netPreviewFor(grabConfirmFor, Number(grabConfirmFor.price ?? grabConfirmFor.budget ?? 0)).rate * 1000) / 10}%）
                {` · 扣除抽佣后预计净得 `}
                <span className="font-black text-[var(--color-duo-green-ink)]">
                  {formatYuan(netPreviewFor(grabConfirmFor, Number(grabConfirmFor.price ?? grabConfirmFor.budget ?? 0)).net)}
                </span>
              </p>
              <p className="text-xs text-[var(--color-duo-wolf)]">违约责任按智能协议退款规则执行；确认后立即生成协议并锁定本单，买家付款到平台暂存后开始服务。</p>
            </div>
          ) : undefined
        }
      />

      <TrustProfileModal userId={trustUserId} onClose={() => setTrustUserId(null)} />
    </div>
  );
}
