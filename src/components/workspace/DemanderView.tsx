"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useSession } from "@/components/SessionProvider";
import { useRealtimeSync } from "@/lib/realtime/useRealtimeSync";
import { getBrowserSupabase } from "@/lib/supabase-browser";
import { DEMAND_STATUS_LABELS, FUND_STATUS_LABELS, UNKNOWN_STATUS_LABEL } from "./status-labels";
import ConfirmDialog from "./ConfirmDialog";
import { ModalShell } from "@/components/shared/ModalShell";
import TrustProfileModal from "./TrustProfileModal";
import { ListSkeleton } from "./Skeletons";
import AiDemandCabin, { type CabinPublishResult } from "./AiDemandCabin";
import Batch20PublishPanel, { EMPTY_BATCH20_PUBLISH, type Batch20PublishValue } from "./Batch20PublishPanel";
import RecurringPlans from "./RecurringPlans";
import OnboardingChecklist from "./OnboardingChecklist";
import DuoEmpty from "@/components/shared/DuoEmpty";
import { formatYuan } from "@/lib/format";
import { DEFAULT_COMMISSION_POLICY } from "@/base/pricing/commission";
import { Calendar, Inbox, MapPin, MessageCircle, Monitor, Share2, ShieldCheck, Zap } from "lucide-react";
import { maskPublicArea } from "@/lib/demand/public-area"; import { usePlatformFeatures } from "./usePlatformFeatures";
import { WebGeoSrc } from "@/adapters/geo/geoAdapter";

interface TemplateRow {
  ammo_id: string;
  category: string;
  version: string | null;
}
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
interface StageDraft {
  title: string;
  weightPct: number;
  acceptance: string;
}

const inputCls =
  "w-full rounded-lg border border-[var(--color-duo-swan)] px-3 py-2 text-base focus:border-[var(--color-duo-blue)] focus:outline-none";
const labelCls = "block text-sm font-medium text-[var(--color-duo-wolf)]";
const primaryBtn =
  "inline-flex min-h-[44px] items-center justify-center rounded-full bg-[var(--color-duo-green)] shadow-sm px-5 py-2 text-sm font-medium text-neutral-900 hover:brightness-105 disabled:opacity-50";

export default function DemanderView({
  capsulePrices,
  ordersOnly = false,
}: { capsulePrices?: Record<string, number>; ordersOnly?: boolean } = {}) {
  const router = useRouter(); const features = usePlatformFeatures();
  const { user } = useSession();
  const [templates, setTemplates] = useState<TemplateRow[]>([]);
  // 批20 发单增益：家庭名义/固定熟人/直签（对话舱与传统表共用，POST 时合并）
  const [b20Publish, setB20Publish] = useState<Batch20PublishValue>(EMPTY_BATCH20_PUBLISH);
  // 批20 家庭页「一键为其发单」深链：?b20Group=&b20Fixed= 预选家庭与固定师傅
  useEffect(() => {
    try {
      const q = new URLSearchParams(window.location.search);
      const g = q.get("b20Group");
      const f = q.get("b20Fixed");
      if (g || f) {
        queueMicrotask(() => {
          setB20Publish((prev) => ({
            ...prev,
            accountGroupId: g ?? prev.accountGroupId,
            fixedProviderId: f ?? prev.fixedProviderId,
          }));
        });
      }
    } catch { /* 参数不可用按普通发单 */ }
  }, []);
  // 5B：AI 对话舱为默认主角；传统填表下沉折叠。
  const [showLegacyForm, setShowLegacyForm] = useState(false);
  // 22A：对话舱是否已开聊（欢迎态隐藏右栏）；自带直签快捷面板仅欢迎态按需展开，开聊后收进草案卡高级约定。
  const [cabinStarted, setCabinStarted] = useState(false);
  const [b20QuickOpen, setB20QuickOpen] = useState(false);
  // 22A：订单页高亮深链（发布成功直达）
  const [highlightId, setHighlightId] = useState<string | null>(null);
  useEffect(() => {
    try {
      const h = new URLSearchParams(window.location.search).get("highlight");
      if (h) queueMicrotask(() => setHighlightId(h));
    } catch { /* 参数不可用按普通列表 */ }
  }, []);
  const [sentence, setSentence] = useState("");
  const [genBusy, setGenBusy] = useState(false);
  const [genMsg, setGenMsg] = useState("");
  const [ammoId, setAmmoId] = useState("");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [budget, setBudget] = useState("");
  const [startsAt, setStartsAt] = useState("");
  const [notesText, setNotesText] = useState("");
  const [stageMode, setStageMode] = useState<"single" | "multi">("single");
  const [stages, setStages] = useState<StageDraft[]>([
    { title: "上门服务", weightPct: 40, acceptance: "到场并完成约定服务" },
    { title: "完工交付", weightPct: 60, acceptance: "拍照验收通过" },
  ]);
  const [planBusy, setPlanBusy] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState("");
  // 8A 字段级就地错误（一次全量校验，不再逐条弹窗式报错）
  const [fieldErrs, setFieldErrs] = useState<{ title?: string; budget?: string; stages?: string }>({});
  const [needVerif, setNeedVerif] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState<DemandRow | null>(null);
  // 批14 需求分享：复制脱敏摘要 + 直达链接（绝不含精确门牌）
  const [copiedDemandId, setCopiedDemandId] = useState<string | null>(null);
  const shareDemand = async (d: DemandRow) => {
    const link = `${window.location.origin}/demands/${d.id}${user?.id ? `?ref=${user.id}` : ""}`;
    const text = `【OTO 同城服务】${d.title}${d.price != null ? ` · 预算 ¥${d.price}` : ""}，熟人接单走平台保障，详情：${link}`;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand("copy"); } catch { /* 复制失败保持按钮态 */ }
      ta.remove();
    }
    setCopiedDemandId(d.id);
    setTimeout(() => setCopiedDemandId(null), 2000);
  };
  const [demands, setDemands] = useState<DemandRow[]>([]);
  const [demandsLoading, setDemandsLoading] = useState(true);
  const [contractByDemand, setContractByDemand] = useState<Record<string, { id: string; fund_status: string }>>({});
  // 模块6 跨页未读：按合同聚合的聊天未读数（卡片角标）
  const [chatUnread, setChatUnread] = useState<Record<string, number>>({});
  const loadChatUnread = useCallback(async () => {
    if (!user?.id) return; // 会话未就绪不发请求（避免 401 污染控制台）
    try {
      const r = await fetch("/api/chat/unread");
      if (!r.ok) return;
      const j = (await r.json().catch(() => null)) as { unread?: Record<string, number> } | null;
      setChatUnread(j?.unread ?? {});
    } catch {
      /* 未读聚合失败不打扰列表主链 */
    }
  }, [user?.id]);
  const [providerNames, setProviderNames] = useState<Record<string, string>>({});
  const [trustUserId, setTrustUserId] = useState<string | null>(null);
  // 模块2 传统表单地址/模式 + 报价抽屉
  const [legacyArea, setLegacyArea] = useState("");
  const [legacyExact, setLegacyExact] = useState("");
  const [legacyOnline, setLegacyOnline] = useState(false);
  const [legacyQuoteMode, setLegacyQuoteMode] = useState<"A1" | "A2" | "B">("A1");
  // 批12 极速直签（干完确认再扣款） + 周期重复（传统表单与对话舱同口径）
  const [legacyPreAuth, setLegacyPreAuth] = useState(false);
  const [legacyRecurringOn, setLegacyRecurringOn] = useState(false);
  const [legacyRecurringFreq, setLegacyRecurringFreq] = useState<"weekly" | "biweekly" | "monthly">("weekly");
  const [legacyRecurringCycles, setLegacyRecurringCycles] = useState(4);
  const [legacyGeo, setLegacyGeo] = useState<{ lat: number; lng: number } | null>(null);
  const [quoteCounts, setQuoteCounts] = useState<Record<string, number>>({});
  const [quotesDemand, setQuotesDemand] = useState<DemandRow | null>(null);
  const [quotesList, setQuotesList] = useState<Array<{ id: string; providerId: string; amount: number; message: string; status: string; provider: { displayName: string; creditScore: number; verified: boolean } | null }>>([]);
  const [quotesBusy, setQuotesBusy] = useState("");
  // 模块4 ¥1 诚意金发布前确认（Promise 化确认框）
  const [depositOpen, setDepositOpen] = useState(false);
  const depositResolverRef = useRef<((v: boolean) => void) | null>(null);
  const ensurePublishDeposit = async (): Promise<{ depositId: string | null; error?: string }> => {
    try {
      const r = await fetch("/api/demands/publish-quota");
      if (!r.ok) return { depositId: null };
      const q = (await r.json().catch(() => null)) as { depositRequired?: boolean } | null;
      if (!q?.depositRequired) return { depositId: null };
      const confirmed = await new Promise<boolean>((res) => {
        depositResolverRef.current = res;
        setDepositOpen(true);
      });
      if (!confirmed) return { depositId: null, error: "已取消发布（未支付诚意发布金）" };
      const pr = await fetch("/api/demands/publish-deposit", { method: "POST" });
      const pj = (await pr.json().catch(() => null)) as { deposit?: { id?: string }; reason?: string } | null;
      if (!pr.ok || !pj?.deposit?.id) return { depositId: null, error: pj?.reason || "诚意金缴纳失败，请稍后再试" };
      return { depositId: pj.deposit.id };
    } catch {
      return { depositId: null };
    }
  };

  const loadTemplates = useCallback(async () => {
    const sb = getBrowserSupabase();
    if (!sb) return;
    const { data } = await sb
      .from("ammo_templates")
      .select("ammo_id, category, version")
      .eq("enabled", true)
      .order("category", { ascending: true });
    if (data) setTemplates(data as TemplateRow[]);
  }, []);

  const loadDemands = useCallback(async () => {
    const sb = getBrowserSupabase();
    if (!sb || !user) { setDemandsLoading(false); return; }
    const { data } = await sb
      .from("demands")
      .select("id, protocol_id, title, status, price, budget, matched_provider_id, timeslot_start, created_at")
      .eq("demander_id", user.id)
      .order("created_at", { ascending: false })
      .limit(20);
    const rows = (data ?? []) as DemandRow[];
    setDemands(rows);
    if (rows.length > 0) {
      const ids = rows.map((r) => r.id);
      const { data: contracts } = await sb
        .from("contracts")
        .select("id, demand_id, fund_status")
        .in("demand_id", ids)
        .order("created_at", { ascending: false });
      const map: Record<string, { id: string; fund_status: string }> = {};
      for (const c of (contracts ?? []) as Array<{ id: string; demand_id: string; fund_status: string }>) {
        if (!map[c.demand_id]) map[c.demand_id] = { id: c.id, fund_status: c.fund_status };
      }
      setContractByDemand(map);
      const pids = [...new Set(rows.map((r) => r.matched_provider_id).filter(Boolean))] as string[];
      if (pids.length > 0) {
        // 模块1：不再浏览器直查他人 profiles（RLS 仅本人可读，恒空）；改走公开信任名片白名单 DTO。
        const entries = await Promise.all(
          pids.map(async (pid) => {
            try {
              const r = await fetch(`/api/users/${pid}/trust-profile`);
              if (!r.ok) return null;
              const j = (await r.json().catch(() => null)) as { trustProfile?: { displayName?: string } } | null;
              return j?.trustProfile?.displayName ? ([pid, j.trustProfile.displayName] as const) : null;
            } catch {
              return null;
            }
          }),
        );
        const names: Record<string, string> = {};
        for (const e of entries) if (e) names[e[0]] = e[1];
        setProviderNames(names);
      }
      // 模块2：开放单报价计数（B 模式抽屉入口徽章）
      const openRows = rows.filter((r) => r.status === "OPEN" || r.status === "BOOKED");
      if (openRows.length > 0) {
        const countEntries = await Promise.all(
          openRows.map(async (r) => {
            try {
              const rr = await fetch(`/api/demands/${r.id}/quotes`);
              if (!rr.ok) return [r.id, 0] as const;
              const jj = (await rr.json().catch(() => null)) as { count?: number } | null;
              return [r.id, jj?.count ?? 0] as const;
            } catch {
              return [r.id, 0] as const;
            }
          }),
        );
        const counts: Record<string, number> = {};
        for (const [did, c] of countEntries) counts[did] = c;
        setQuoteCounts(counts);
      }
    }
    setDemandsLoading(false);
  }, [user]);

  useEffect(() => {
    void (async () => {
      await loadTemplates();
      await loadDemands();
    })();
  }, [loadTemplates, loadDemands]);

  useEffect(() => {
    void (async () => {
      await loadChatUnread();
    })();
  }, [loadChatUnread, user?.id]);

  // 13B 下单人订单列表实时：接单/状态推进/合同变更秒级刷新（切后台补拉同基线）。
  useEffect(() => { const t = setInterval(() => { if (document.visibilityState === "visible") void loadDemands(); }, 30_000); return () => clearInterval(t); }, [loadDemands]); // demands 摘 realtime 发布后靠轮询保鲜（20261231）

  useRealtimeSync({
    channelName: `demander-orders:${user?.id ?? "anon"}`,
    subscriptions: user?.id
      ? [
          { table: "contracts", filter: `customer_id=eq.${user.id}` },
          { table: "demand_quotes" },
          { table: "contract_messages", event: "INSERT" },
        ]
      : [],
    onChange: () => { void loadDemands(); void loadChatUnread(); },
    enabled: !!user?.id,
  });

  // 22A：订单深链高亮定位（列表加载完成后滚动到目标单）
  useEffect(() => {
    if (!highlightId || demandsLoading) return;
    const el = document.querySelector(`[data-demand-card="${highlightId}"]`);
    if (el) el.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [highlightId, demandsLoading, demands]);

  const selectedTemplate = templates.find((t) => t.ammo_id === ammoId);

  const generateTemplate = async () => {
    if (!sentence.trim()) return;
    setGenBusy(true);
    setGenMsg("");
    try {
      const res = await fetch("/api/growth/ammo", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sentence: sentence.trim() }),
      });
      const j = (await res.json().catch(() => ({}))) as { ok?: boolean; ammoId?: string; errors?: string[] };
      if (!res.ok || !j.ok) {
        setGenMsg(`模板生成没有成功：${j.errors?.join("；") || "请换种说法再试"}`);
        return;
      }
      await loadTemplates();
      if (j.ammoId) setAmmoId(j.ammoId);
      setGenMsg("新行业模板已生成并保存到数据库，可直接在下方选用发布。");
    } catch {
      setGenMsg("模板生成请求失败，请稍后再试。");
    } finally {
      setGenBusy(false);
    }
  };

  const requestStagePlan = async () => {
    setPlanBusy(true);
    setFeedback("");
    try {
      const res = await fetch("/api/demands/stage-plan", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          category: selectedTemplate?.category ?? "综合服务",
          description: description || title,
          amount: Number(budget) || undefined,
        }),
      });
      const j = (await res.json().catch(() => ({}))) as {
        plan?: StageDraft[];
        source?: string;
      };
      if (!res.ok || !Array.isArray(j.plan)) {
        setFeedback("阶段拆分没有成功，已为你备好可手改的两期模板。");
        setStageMode("multi");
        return;
      }
      setStages(j.plan.map((s) => ({ title: s.title, weightPct: s.weightPct, acceptance: s.acceptance })));
      setStageMode("multi");
      setFeedback(`AI 已按描述拆好 ${j.plan.length} 期，可增减调整，权重合计须等于 100。`);
    } catch {
      setFeedback("阶段拆分请求失败，已为你备好可手改的两期模板。");
      setStageMode("multi");
    } finally {
      setPlanBusy(false);
    }
  };

  const weightSum = stages.reduce((s, x) => s + (Number(x.weightPct) || 0), 0);

  // 9 批防重同步锁（传统表 + 对话舱两条发布路径共用同一把锁语义）。
  const publishLockRef = useRef(false);

  // 批20：把家庭归因/固定熟人与直签开关合并进发单体（直签优先于固定熟人作受邀方）
  const withBatch20Publish = (body: Record<string, unknown>): Record<string, unknown> => {
    const out: Record<string, unknown> = { ...body };
    const biz = ((out.bizParams ?? {}) as Record<string, unknown>) ?? {};
    const nextBiz: Record<string, unknown> = { ...biz };
    if (b20Publish.accountGroupId) {
      out.accountGroupId = b20Publish.accountGroupId;
      nextBiz.accountGroupId = b20Publish.accountGroupId;
    }
    if (b20Publish.directOn) {
      out.isDirectContract = true;
      nextBiz.isDirectContract = true;
      const target = b20Publish.directTarget.trim();
      if (target) {
        out.targetProviderId = target;
        nextBiz.targetProviderId = target;
      }
      if (b20Publish.directSplitNote.trim()) nextBiz.directSplitPreset = b20Publish.directSplitNote.trim();
    } else if (b20Publish.fixedProviderId) {
      out.targetProviderId = b20Publish.fixedProviderId;
      nextBiz.targetProviderId = b20Publish.fixedProviderId;
    }
    out.bizParams = nextBiz;
    return out;
  };

  const submitDemand = async () => {
    if (publishLockRef.current) return;
    publishLockRef.current = true;
    setFeedback("");
    setNeedVerif(false);
    const errs: { title?: string; budget?: string; stages?: string } = {};
    if (!title.trim()) errs.title = "请填写需求标题。";
    if (!budget || !(Number(budget) > 0)) errs.budget = "请填写正确的预算金额（元）。";
    if (stageMode === "multi" && weightSum !== 100) {
      errs.stages = `分期权重合计是 ${weightSum}，必须等于 100 才能发布。`;
    }
    setFieldErrs(errs);
    if (Object.keys(errs).length > 0) {
      publishLockRef.current = false;
      document.getElementById(errs.title ? "ws-title" : "ws-budget")?.focus();
      return;
    }
    setSubmitting(true);
    try {
      const dep = await ensurePublishDeposit();
      if (dep.error) {
        publishLockRef.current = false;
        setSubmitting(false);
        setFeedback(dep.error);
        return;
      }
      const notes = notesText.split("\n").map((s) => s.trim()).filter(Boolean);
      const res = await fetch("/api/demands", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(withBatch20Publish({
          title: title.trim(),
          description: description.trim() || title.trim(),
          budget: Number(budget),
          category: selectedTemplate?.category ?? "综合服务",
          ...(ammoId ? { ammoId } : {}),
          // 模块2 地址分层 + 纯线上 + 接单模式（传统表单与对话舱同口径）
          bizParams: {
            ...(notes.length ? { notes } : {}),
            area: legacyOnline ? "纯线上远程交付" : maskPublicArea(legacyArea || legacyExact),
            ...(legacyExact.trim() && !legacyOnline ? { exactAddress: legacyExact.trim() } : {}),
            ...(legacyOnline ? { onlineOnly: true } : {}),
            quoteMode: legacyQuoteMode,
            ...(legacyQuoteMode !== "A1" ? { allowProviderQuote: true } : {}),
            ...(legacyPreAuth && legacyQuoteMode === "A1" ? { preAuthorized: true } : {}),
            ...(legacyRecurringOn ? { recurring: { frequency: legacyRecurringFreq, totalCycles: legacyRecurringCycles } } : {}),
          },
          ...(legacyPreAuth && legacyQuoteMode === "A1" ? { preAuthorized: true } : {}),
          ...(legacyRecurringOn ? { recurring: { frequency: legacyRecurringFreq, totalCycles: legacyRecurringCycles } } : {}),
          ...(legacyGeo && !legacyOnline ? { latitude: legacyGeo.lat, longitude: legacyGeo.lng } : {}),
          ...(dep.depositId ? { publishDepositId: dep.depositId } : {}),
          ...(startsAt ? { startsAt: new Date(startsAt).toISOString() } : {}),
          ...(stageMode === "multi" ? { stages } : {}),
        })),
      });
      const j = (await res.json().catch(() => ({}))) as { error?: string; message?: string; reason?: string; code?: string };
      if (!res.ok) {
        if (j.code === "VERIFICATION_REQUIRED") setNeedVerif(true);
        setFeedback(`发布失败：${j.reason || j.message || j.error || "请稍后重试"}`);
        return;
      }
      setFeedback("发布成功！系统已开始为你匹配服务方，匹配到人后会第一时间通知对方，并在这里显示接单人。");
      setTitle(""); setDescription(""); setBudget(""); setStartsAt(""); setNotesText("");
      await loadDemands();
    } catch {
      setFeedback("发布请求失败，请检查网络后重试。");
    } finally {
      publishLockRef.current = false;
      setSubmitting(false);
    }
  };

  // 5B 对话舱发射：桥已组装请求体，这里只负责真实 POST 与结果回收（含实名门禁透传）。
  const publishFromCabin = async (body: Record<string, unknown>): Promise<CabinPublishResult> => {
    if (publishLockRef.current) {
      return { ok: false, message: "正在发布中，请稍候片刻（已防止重复提交）。" };
    }
    publishLockRef.current = true;
    setNeedVerif(false);
    try {
      const dep = await ensurePublishDeposit();
      if (dep.error) {
        return { ok: false, message: dep.error };
      }
      const merged = withBatch20Publish(body);
      const res = await fetch("/api/demands", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(dep.depositId ? { ...merged, publishDepositId: dep.depositId } : merged),
      });
      const j = (await res.json().catch(() => ({}))) as { error?: string; message?: string; reason?: string; code?: string; demandId?: string | null };
      if (!res.ok) {
        if (j.code === "VERIFICATION_REQUIRED") setNeedVerif(true);
        return { ok: false, code: j.code, message: `发布失败：${j.reason || j.message || j.error || "请稍后重试"}` };
      }
      await loadDemands();
      return { ok: true, demandId: j.demandId ?? undefined, message: "发布成功！系统已开始为你匹配服务方，匹配到人后会第一时间通知对方。" };
    } catch {
      return { ok: false, message: "发布请求失败，请检查网络后重试。" };
    } finally {
      publishLockRef.current = false;
    }
  };

  // 模块2 报价抽屉：打开某单报价列表（本人需求才有计数入口）
  const openQuotes = async (d: DemandRow) => {
    setQuotesDemand(d);
    setQuotesList([]);
    try {
      const r = await fetch(`/api/demands/${d.id}/quotes`);
      const j = (await r.json().catch(() => null)) as { quotes?: typeof quotesList } | null;
      if (r.ok && j?.quotes) setQuotesList(j.quotes);
    } catch {
      /* 抽屉内空态兜底 */
    }
  };

  const selectQuote = async (quoteId: string) => {
    if (!quotesDemand || quotesBusy) return;
    setQuotesBusy(quoteId);
    try {
      const r = await fetch(`/api/demands/${quotesDemand.id}/select-quote`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ quoteId }),
      });
      const j = (await r.json().catch(() => ({}))) as { contractId?: string; reason?: string; error?: string };
      if (!r.ok || !j.contractId) {
        setFeedback(`选定失败：${j.reason || j.error || "请稍后重试"}`);
        return;
      }
      router.push(`/workspace/contracts/${j.contractId}`);
    } catch {
      setFeedback("选定失败：网络异常，请稍后重试。");
    } finally {
      setQuotesBusy("");
    }
  };

  const cancelDemand = async (d: DemandRow) => {
    try {
      const res = await fetch(`/api/demands/${d.id}/cancel`, { method: "POST" });
      const j = (await res.json().catch(() => ({}))) as { error?: string; message?: string; compensation?: number };
      if (!res.ok) {
        setFeedback(`取消失败：${j.message || j.error || "当前状态不可取消"}`);
        return;
      }
      await loadDemands();
    } catch {
      setFeedback("取消请求失败，请稍后重试。");
    }
  };

  const canCancel = (s: string) =>
    ["OPEN", "BOOKED", "ASSIGNED", "DEPARTED", "ARRIVED"].includes(s);

  return (
    <div className="space-y-8">
      {!ordersOnly && user?.id && <OnboardingChecklist userId={user.id} />}
      {/* 5B AI 对话舱（默认主角）+ 折叠传统填表入口；22A 订单列表剥离至 /workspace/orders */}
      {!ordersOnly && (
      <>
      <section>
        <div className="flex items-center justify-end gap-2 pb-3">
          <h2 className="sr-only">AI 对话发单</h2>
          {!cabinStarted && (
            <button
              type="button"
              data-testid="b20-quick-toggle"
              onClick={() => setB20QuickOpen((v) => !v)}
              aria-expanded={b20QuickOpen}
              className="inline-flex min-h-[44px] shrink-0 items-center rounded-full border border-[var(--color-duo-swan)] bg-white px-3.5 py-1.5 text-xs text-[var(--color-duo-wolf)] shadow-sm hover:bg-[var(--color-duo-polar)]"
            >
              {b20QuickOpen ? "收起直签/家庭发单" : "更多方式：自带直签 / 家庭发单"}
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowLegacyForm((v) => !v)}
            aria-expanded={showLegacyForm}
            className="inline-flex min-h-[44px] shrink-0 items-center rounded-full border border-[var(--color-duo-swan)] bg-white px-3.5 py-1.5 text-xs text-[var(--color-duo-wolf)] shadow-sm hover:bg-[var(--color-duo-polar)]"
          >
            {showLegacyForm ? "收起传统填表" : "更多方式：切换手动填表"}
          </button>
        </div>
        {b20QuickOpen && !cabinStarted && (
          <div className="pb-3">
            <Batch20PublishPanel value={b20Publish} onChange={setB20Publish} authed={!!user} />
          </div>
        )}
        <AiDemandCabin
          batch20Summary={
            b20Publish.directOn
              ? `本单走自带关系直签平台暂存：平台固定 ${Math.round(DEFAULT_COMMISSION_POLICY.directRate * 100)}%（封顶 ¥${DEFAULT_COMMISSION_POLICY.directCapYuan}），不叠加补贴券；费用结算时扣除。`
              : b20Publish.accountGroupId
                ? `以家庭名义发单${b20Publish.fixedProviderId ? " · 优先家庭严选固定熟人师傅" : ""}，户主可同步查看并代付。`
                : undefined
          }
          advancedSlot={<Batch20PublishPanel value={b20Publish} onChange={setB20Publish} authed={!!user} />}
          onStartedChange={setCabinStarted}
          capsuleStartPrices={capsulePrices}
          onPublish={publishFromCabin}
          knownAmmoIdFor={(category) => templates.find((t) => t.category === category)?.ammo_id ?? null}
          isAuthed={!!user}
          onRequestLogin={() => {
            // 整页跳转：/login 服务端重定向到 /?auth=open，软导航不落地会丢抽屉唤起。
            window.location.href = `/login?next=${encodeURIComponent(`${window.location.pathname}${window.location.search}`)}`;
          }}
        />
      </section>
      <div className="flex justify-center">
        <Link href="/workspace/orders" className="inline-flex min-h-[44px] items-center gap-1 rounded-full border border-[var(--color-duo-swan)] bg-white px-4 text-sm font-bold text-[var(--color-duo-blue-ink)] shadow-sm hover:bg-[var(--color-duo-blue-mist)]">
          查看我的订单 →
        </Link>
      </div>
      </>
      )}

      {ordersOnly && <RecurringPlans />}

      {!ordersOnly && showLegacyForm && (
      <section className="duo-card p-5">
        <h2 className="text-lg font-bold text-[var(--color-duo-eel)]">发布新需求（传统填表）</h2>
        <p className="mt-1 text-sm text-[var(--color-duo-wolf)]">选模板（或一句话生成新模板）→ 填预算与时间 → 系统自动匹配服务方并通知到对方铃铛。</p>

        <div className="mt-4 rounded-2xl bg-[var(--color-duo-polar)] p-3">
          <label className={labelCls} htmlFor="ws-sentence">一句话生成新行业模板（可选）</label>
          <div className="mt-1 flex gap-2">
            <input
              id="ws-sentence"
              className={inputCls}
              placeholder="例如：周六上门维修空调，预算 150"
              value={sentence}
              onChange={(e) => setSentence(e.target.value)}
            />
            <button onClick={() => void generateTemplate()} disabled={genBusy || !sentence.trim()} className="shrink-0 rounded-lg bg-[var(--color-duo-eel)] px-4 text-sm font-medium text-white hover:bg-[var(--color-duo-wolf)] disabled:opacity-50">
              {genBusy ? "生成中…" : "生成并保存模板"}
            </button>
          </div>
          {genMsg && <p className="mt-2 text-sm text-[var(--color-duo-wolf)]">{genMsg}</p>}
        </div>

        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <div>
            <label className={labelCls} htmlFor="ws-template">行业模板（已落库）</label>
            <select id="ws-template" className={inputCls} value={ammoId} onChange={(e) => setAmmoId(e.target.value)}>
              <option value="">不选模板（纯文本发布）</option>
              {templates.map((t) => (
                <option key={t.ammo_id} value={t.ammo_id}>
                  {t.category}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className={labelCls} htmlFor="ws-budget">预算金额（元，必填）</label>
            <input
              id="ws-budget"
              type="number"
              min="1"
              aria-invalid={!!fieldErrs.budget}
              className={`${inputCls} ${fieldErrs.budget ? "border-red-400" : ""}`}
              placeholder="200"
              value={budget}
              onChange={(e) => {
                setBudget(e.target.value);
                if (fieldErrs.budget) setFieldErrs((p) => ({ ...p, budget: undefined }));
              }}
            />
            {fieldErrs.budget && <p className="mt-1 text-xs text-red-600" role="alert">{fieldErrs.budget}</p>}
          </div>
          <div>
            <label className={labelCls} htmlFor="ws-title">需求标题（必填）</label>
            <input
              id="ws-title"
              aria-invalid={!!fieldErrs.title}
              className={`${inputCls} ${fieldErrs.title ? "border-red-400" : ""}`}
              placeholder="厨房深度保洁"
              value={title}
              onChange={(e) => {
                setTitle(e.target.value);
                if (fieldErrs.title) setFieldErrs((p) => ({ ...p, title: undefined }));
              }}
            />
            {fieldErrs.title && <p className="mt-1 text-xs text-red-600" role="alert">{fieldErrs.title}</p>}
          </div>
          <div>
            <label className={labelCls} htmlFor="ws-startsat">约定开始时间（可填，预约单）</label>
            <input id="ws-startsat" type="datetime-local" className={inputCls} value={startsAt} onChange={(e) => setStartsAt(e.target.value)} />
          </div>
        </div>
        <div className="mt-4">
          <label className={labelCls} htmlFor="ws-desc">需求描述</label>
          <textarea id="ws-desc" rows={3} className={inputCls} placeholder="把要做的事、地点、注意事项说清楚，服务方接单时 AI 会据此生成协议" value={description} onChange={(e) => setDescription(e.target.value)} />
        </div>
        <div className="mt-4">
          <label className={labelCls} htmlFor="ws-notes">补充约定（每行一条，随单落库并写入智能协议）</label>
          <textarea id="ws-notes" rows={2} className={inputCls} placeholder={"自带工具\n周六上午到场"} value={notesText} onChange={(e) => setNotesText(e.target.value)} />
        </div>
        {/* 模块2 传统表单地址双保险 + 纯线上 + 接单模式 */}
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <div className="space-y-2">
            <label className={labelCls} htmlFor="ws-area">商圈/小区（大厅可见脱敏后）</label>
            <input id="ws-area" className={inputCls} placeholder="如 国贸 / 望京SOHO" value={legacyArea} onChange={(e) => setLegacyArea(e.target.value)} disabled={legacyOnline} />
          </div>
          <div className="space-y-2">
            <label className={labelCls} htmlFor="ws-exact">精确门牌（仅成交后可见）</label>
            <input id="ws-exact" className={inputCls} placeholder="如 幸福家园3号楼2单元802室" value={legacyExact} onChange={(e) => setLegacyExact(e.target.value)} disabled={legacyOnline} />
          </div>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="legacy-locate-btn"
            onClick={() => void (async () => {
              const p = await new WebGeoSrc().current().catch(() => null);
              if (p) { setLegacyGeo(p); setFeedback("已定位到当前区域，大厅将按距离展示脱敏商圈。"); }
              else setFeedback("未取到当前位置，可直接填写商圈名。");
            })()}
            className="inline-flex min-h-[44px] items-center rounded-full bg-[var(--color-duo-blue-mist)] px-3.5 text-xs font-bold text-[var(--color-duo-blue-ink)]"
          >
            <MapPin className="mr-1 inline size-4" aria-hidden="true" />一键当前定位
          </button>
          <label className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full border border-[var(--color-duo-swan)] bg-white px-3 text-xs font-bold text-[var(--color-duo-eel)]">
            <input type="checkbox" checked={legacyOnline} onChange={(e) => setLegacyOnline(e.target.checked)} data-testid="legacy-online-toggle" className="h-4 w-4" />
            <Monitor className="size-4 text-[var(--color-duo-blue-ink)]" aria-hidden="true" />纯线上远程交付（免地址与距离）
          </label>
          {features.advancedQuoteModes && (<select
            aria-label="接单模式"
            data-testid="legacy-quote-mode"
            value={legacyQuoteMode}
            onChange={(e) => setLegacyQuoteMode(e.target.value as "A1" | "A2" | "B")}
            className="min-h-[44px] rounded-full border border-[var(--color-duo-swan)] bg-white px-3 text-xs font-medium text-[var(--color-duo-eel)]"
          >
            <option value="A1">快接直签</option>
            <option value="A2">单接可带报价</option>
            <option value="B">多人报价比选</option>
          </select>)}
          <label className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full border border-[var(--color-duo-swan)] bg-white px-3 text-xs font-bold text-[var(--color-duo-eel)]">
            <input type="checkbox" checked={legacyPreAuth} disabled={legacyQuoteMode !== "A1"} onChange={(e) => setLegacyPreAuth(e.target.checked)} data-testid="legacy-preauth-toggle" className="h-4 w-4" />
            <Zap className="size-4 text-amber-500" aria-hidden="true" />接单即自动平台保障生效（极速直签，仅快接直签）
          </label>
          <label className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full border border-[var(--color-duo-swan)] bg-white px-3 text-xs font-bold text-[var(--color-duo-eel)]">
            <input type="checkbox" checked={legacyRecurringOn} onChange={(e) => setLegacyRecurringOn(e.target.checked)} data-testid="legacy-recurring-toggle" className="h-4 w-4" />
            <Calendar className="size-4 text-[var(--color-duo-blue-ink)]" aria-hidden="true" />周期重复服务（按次付款到平台暂存）
          </label>
          {legacyRecurringOn && (
            <>
              <select
                aria-label="周期重复频率"
                data-testid="legacy-recurring-freq"
                value={legacyRecurringFreq}
                onChange={(e) => setLegacyRecurringFreq(e.target.value as "weekly" | "biweekly" | "monthly")}
                className="min-h-[44px] rounded-full border border-[var(--color-duo-swan)] bg-white px-3 text-xs font-medium text-[var(--color-duo-eel)]"
              >
                <option value="weekly">每周一次</option>
                <option value="biweekly">每两周一次</option>
                <option value="monthly">每月一次</option>
              </select>
              <label className="inline-flex min-h-[44px] items-center gap-1.5 text-xs font-bold text-[var(--color-duo-wolf)]">
                共
                <input aria-label="周期总次数" data-testid="legacy-recurring-cycles" type="number" min={2} max={12} value={legacyRecurringCycles} onChange={(e) => setLegacyRecurringCycles(Math.max(2, Math.min(12, Number(e.target.value) || 2)))} className="min-h-[44px] w-16 rounded-full border border-[var(--color-duo-swan)] bg-white px-2 text-center text-base text-[var(--color-duo-eel)]" />
                期
              </label>
            </>
          )}
          {legacyGeo && <span className="text-[11px] text-[var(--color-duo-wolf)]">已定位 {legacyGeo.lat.toFixed(4)}, {legacyGeo.lng.toFixed(4)}</span>}
        </div>

        <div className="mt-4">
          <span className={labelCls}>验收分期</span>
          <div className="mt-1 flex flex-wrap gap-2">
            <button onClick={() => setStageMode("single")} className={`rounded-full px-4 py-1.5 text-sm min-h-[44px] inline-flex items-center ${stageMode === "single" ? "bg-[var(--color-duo-green)] font-medium text-neutral-900" : "border border-[var(--color-duo-swan)] bg-white"}`}>
              1 期整单交付
            </button>
            <button onClick={() => setStageMode("multi")} className={`rounded-full px-4 py-1.5 text-sm min-h-[44px] inline-flex items-center ${stageMode === "multi" ? "bg-[var(--color-duo-green)] font-medium text-neutral-900" : "border border-[var(--color-duo-swan)] bg-white"}`}>
              多期分段验收
            </button>
            <button onClick={() => void requestStagePlan()} disabled={planBusy} className="rounded-full border border-[var(--color-duo-green)] px-4 py-1.5 text-sm min-h-[44px] inline-flex items-center text-[var(--color-duo-green-ink)] hover:bg-[var(--color-duo-polar)] disabled:opacity-50">
              {planBusy ? "AI 拆分中…" : "AI 帮我拆分阶段"}
            </button>
          </div>
          {stageMode === "multi" && (
            <div className="mt-3 space-y-2">
              {stages.map((s, i) => (
                <div key={i} className="grid gap-2 sm:grid-cols-[1fr_90px_1.4fr_auto]">
                  <input className={inputCls} value={s.title} placeholder="阶段名" onChange={(e) => setStages((prev) => prev.map((x, xi) => (xi === i ? { ...x, title: e.target.value } : x)))} />
                  <input className={inputCls} type="number" min="1" max="99" value={s.weightPct} placeholder="权重%" onChange={(e) => setStages((prev) => prev.map((x, xi) => (xi === i ? { ...x, weightPct: Number(e.target.value) } : x)))} />
                  <input className={inputCls} value={s.acceptance} placeholder="验收标准" onChange={(e) => setStages((prev) => prev.map((x, xi) => (xi === i ? { ...x, acceptance: e.target.value } : x)))} />
                  <button className="inline-flex min-h-[44px] items-center rounded-lg border border-[var(--color-duo-swan)] px-3 text-sm text-[var(--color-duo-wolf)] hover:bg-[var(--color-duo-polar)]" onClick={() => setStages((prev) => prev.filter((_, xi) => xi !== i))}>删除</button>
                </div>
              ))}
              <div className="flex items-center gap-3">
                <button className="rounded-lg border border-[var(--color-duo-swan)] px-3 py-1.5 text-base min-h-[44px]" onClick={() => setStages((prev) => [...prev, { title: "", weightPct: 0, acceptance: "" }])}>+ 加一期</button>
                <span className={`text-sm ${weightSum === 100 ? "text-[var(--color-duo-green-ink)]" : "text-red-600"}`}>权重合计 {weightSum}%（须等于 100）</span>
                {fieldErrs.stages && <span className="text-xs text-red-600" role="alert">{fieldErrs.stages}</span>}
              </div>
            </div>
          )}
        </div>

        {feedback && (
          <p
            className={`mt-4 rounded-lg px-4 py-3 text-sm ${
              feedback.startsWith("发布失败") || feedback.startsWith("发布请求失败") || feedback.startsWith("取消失败") || feedback.includes("失败")
                ? "bg-red-50 text-red-800"
                : "bg-[var(--color-duo-blue-mist)] text-blue-900"
            }`}
          >
            {feedback}
            {needVerif && (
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
          </p>
        )}
        <button onClick={() => void submitDemand()} disabled={submitting} className={`${primaryBtn} mt-4`}>
          {submitting ? "发布中…" : "发布需求并开始匹配"}
        </button>
      </section>
      )}

      {ordersOnly && (
      <section>
        <h2 className="text-lg font-bold text-[var(--color-duo-eel)]">我发布的需求与进行中订单</h2>
        {demandsLoading ? (
          <ListSkeleton rows={2} />
        ) : demands.length === 0 ? (
          <div className="mt-2">
            <DuoEmpty
              icon={Inbox}
              desc="还没有发布过需求，先在上方发一单试试。"
              action="发布第一笔需求"
              onAction={() => router.push("/?view=demander")}
              testId="demands-empty"
              launchTestId="demands-empty-action"
            />
          </div>
        ) : null}
        <div className="mt-3 space-y-3">
          {demands.map((d) => {
            const contract = contractByDemand[d.id];
            return (
              <div key={d.id} data-demand-card={d.id} className={`flex flex-wrap items-center gap-3 rounded-2xl border border-[var(--color-duo-swan)] bg-white px-4 py-3 shadow-sm ${highlightId === d.id ? "ring-4 ring-[var(--color-duo-green)]/60" : ""}`}>
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium text-[var(--color-duo-eel)]">{d.title}</div>
                  <div className="mt-0.5 text-xs text-[var(--color-duo-wolf)]">
                    {DEMAND_STATUS_LABELS[d.status] ?? UNKNOWN_STATUS_LABEL}
                    {d.price != null && <> · 预算 ¥{d.price}</>}
                    {d.timeslot_start && <> · 预约 {new Date(d.timeslot_start).toLocaleString()}</>}
                    {d.matched_provider_id && (
                      <>
                        {" · 服务方："}
                        <button
                          type="button"
                          data-testid="provider-trust-entry"
                          onClick={() => setTrustUserId(d.matched_provider_id)}
                          className="font-bold text-[var(--color-duo-blue-ink)] underline"
                        >
                          {providerNames[d.matched_provider_id] ?? "服务方已接单"}
                        </button>
                      </>
                    )}
                    {contract && <> · 合同：{FUND_STATUS_LABELS[contract.fund_status] ?? UNKNOWN_STATUS_LABEL}</>}
                    {contract && (chatUnread[contract.id] ?? 0) > 0 && (
                      <span className="ml-1.5 inline-flex items-center rounded-full bg-red-600 px-2 py-0.5 text-[11px] font-bold text-white" data-testid="demand-unread-badge">
                        <MessageCircle className="mr-0.5 inline size-3.5" aria-hidden="true" />{chatUnread[contract.id]} 条未读
                      </span>
                    )}
                  </div>
                </div>
                {(quoteCounts[d.id] ?? 0) > 0 && (
                  <button
                    type="button"
                    data-testid="demand-quotes-entry"
                    onClick={() => void openQuotes(d)}
                    className="rounded-full bg-amber-100 px-4 py-1.5 text-sm min-h-[44px] inline-flex items-center font-bold text-amber-800 hover:bg-amber-200"
                  >
                    已收到 {quoteCounts[d.id]} 份服务方报价
                  </button>
                )}
                {String(d.status).toUpperCase() === "OPEN" && (
                  <button
                    type="button"
                    data-testid="demand-share-btn"
                    onClick={() => void shareDemand(d)}
                    className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full bg-[var(--color-duo-blue-mist)] px-4 py-1.5 text-sm font-bold text-[var(--color-duo-blue-ink)] shadow-sm active:scale-[0.98]"
                  >
                    <Share2 className="size-4" aria-hidden="true" />
                    {copiedDemandId === d.id ? "已复制链接" : "分享给熟人接单"}
                  </button>
                )}
                {contract && (
                  <Link href={`/workspace/contracts/${contract.id}?chat=open`} className="rounded-full bg-[var(--color-duo-eel)] px-4 py-1.5 text-sm min-h-[44px] inline-flex items-center font-medium text-white hover:bg-[var(--color-duo-wolf)]">
                    查看智能协议
                  </Link>
                )}
                {canCancel(d.status) && (
                  <button onClick={() => setConfirmCancel(d)} className="rounded-full border border-red-300 px-4 py-1.5 text-sm min-h-[44px] inline-flex items-center text-red-700 hover:bg-red-50">
                    取消需求
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </section>

      )}

      <ConfirmDialog
        open={confirmCancel !== null}
        title="取消需求"
        danger
        body={
          confirmCancel
            ? `确定取消「${confirmCancel.title}」吗？取消后将按平台统一规则处理费用归属，操作确认后立即生效。`
            : undefined
        }
        confirmLabel="确认取消"
        onConfirm={() => {
          const d = confirmCancel;
          setConfirmCancel(null);
          if (d) void cancelDemand(d);
        }}
        onCancel={() => setConfirmCancel(null)}
      />

      {/* 模块2 报价对比抽屉：每份报价可直连服务方公开信任名片 */}
      <ModalShell open={!!quotesDemand} onClose={() => setQuotesDemand(null)} label="服务方报价对比" testId="quotes-drawer" panelClassName="max-w-lg p-5">
        {quotesDemand && (
          <>
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-base font-bold text-[var(--color-duo-eel)]">已收到 {quotesList.filter((q) => q.status === "pending").length} 份服务方报价</h3>
              <button
                type="button"
                aria-label="关闭报价抽屉"
                onClick={() => setQuotesDemand(null)}
                className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full border border-[var(--color-duo-swan)] text-[var(--color-duo-wolf)]"
              >
                ✕
              </button>
            </div>
            <p className="mt-1 truncate text-xs text-[var(--color-duo-wolf)]">需求：{quotesDemand.title}</p>
            {quotesList.length === 0 ? (
              <p className="py-8 text-center text-sm text-[var(--color-duo-wolf)]">暂时还没有服务方报价，等待师傅提交中…</p>
            ) : (
              <ul className="mt-3 space-y-2.5">
                {quotesList.map((q) => (
                  <li key={q.id} className="rounded-2xl border border-[var(--color-duo-swan)] bg-white p-3.5 shadow-sm" data-testid="quote-row">
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        data-testid="quote-provider-trust"
                        onClick={() => setTrustUserId(q.providerId)}
                        className="font-bold text-[var(--color-duo-blue-ink)] underline"
                      >
                        {q.provider?.displayName ?? "服务方"}
                      </button>
                      {q.provider?.verified && <span className="inline-flex items-center gap-0.5 text-[11px] font-bold text-[var(--color-duo-green-ink)]"><ShieldCheck className="size-3.5" aria-hidden="true" />实名</span>}
                      <span className="text-xs text-[var(--color-duo-wolf)]">信用 {q.provider?.creditScore ?? "—"}</span>
                      <span className="ml-auto text-base font-black text-[var(--color-duo-eel)]">{formatYuan(Number(q.amount))}</span>
                    </div>
                    {q.message && <p className="mt-1.5 text-sm leading-6 text-[var(--color-duo-eel)]">{q.message}</p>}
                    <p className="mt-1 text-[11px] text-[var(--color-duo-hare)]">
                      {q.status === "pending" ? "待选定" : q.status === "selected" ? "已选定" : q.status === "rejected" ? "未选中（已自动关闭）" : "已撤回"}
                    </p>
                    {q.status === "pending" && quotesDemand.status !== "ASSIGNED" && (
                      <button
                        type="button"
                        data-testid="select-quote-btn"
                        disabled={quotesBusy === q.id}
                        onClick={() => void selectQuote(q.id)}
                        className="mt-2 inline-flex min-h-[44px] items-center rounded-full bg-[var(--color-duo-green)] px-4 text-sm font-bold text-neutral-900 shadow-sm hover:brightness-105 disabled:opacity-50"
                      >
                        {quotesBusy === q.id ? "生成协议中…" : "选定 TA 并生成智能协议"}
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </ModalShell>

      {/* 模块4 ¥1 诚意发布金确认（周免费额度用尽时发单前置） */}
      <ConfirmDialog
        open={depositOpen}
        title="支付 ¥1 防刷诚意发布金"
        confirmLabel="支付 ¥1 并发布"
        cancelLabel="取消发布"
        onCancel={() => {
          setDepositOpen(false);
          depositResolverRef.current?.(false);
          depositResolverRef.current = null;
        }}
        onConfirm={() => {
          setDepositOpen(false);
          depositResolverRef.current?.(true);
          depositResolverRef.current = null;
        }}
        body="本周 3 次免费发单额度已用完。本单需单独预付 ¥1 诚意发布金（独立于合同款）：成交付款到平台暂存后自动原路退回 ¥1；无人接单过期或主动撤单不予退还，防止免费刷广告。"
      />

      <TrustProfileModal userId={trustUserId} onClose={() => setTrustUserId(null)} />
    </div>
  );
}
