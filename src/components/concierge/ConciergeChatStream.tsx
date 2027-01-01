"use client";

/**
 * 管家主对话流（第 1 切片）：微信式气泡主线 + SSE 非阻塞发送（旧流自动中止、新句直接接续）
 * + 结构化微卡片（快速补充/记忆同步/白纸黑字委托审批卡）。
 * 发单复用 draftToDemandBody + POST /api/demands（与 DemanderView.publishFromCabin 同等逻辑，
 * 含 publish-quota/诚意金前置与 clientRequestId 幂等键）；未登录先存本地再跳登录回跳。
 */
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Check, Lightbulb, MessageSquare, Send, ShieldCheck } from "lucide-react";
import type { GuidedField, TalkDraft } from "@/base/order/publish-draft";
import { buildDemandBodyFromDraft } from "@/lib/demand/draft-to-demand";
import type {
  ButlerMood,
  CandidateApprovalPayload,
  CandidateQuoteLite,
  ConciergeActionPayload,
  ConciergeMessage,
  DemandActionPayload,
} from "@/lib/concierge/types";
import { buildClientMessageEventKey } from "@/lib/concierge/logic";
import { streamConciergeChat } from "@/lib/concierge/stream-client";
import DemandApprovalCard from "./DemandApprovalCard";
import CandidateApprovalCard from "./CandidateApprovalCard";
import ContractReadyCard from "./ContractReadyCard";

const TRANSITION = "all 300ms cubic-bezier(0.16, 1, 0.3, 1)" as const;

const INSPIRATIONS: Array<{ label: string; prompt: string }> = [
  { label: "精致家政保洁", prompt: "帮我约一次精致家政保洁" },
  { label: "陪同看病就医", prompt: "家里老人要去医院复查，需要人陪同帮忙" },
  { label: "居家适老小修", prompt: "家里有个居家适老小修想找人上门看看" },
  { label: "日常跑腿收纳", prompt: "日常跑腿收纳想请人帮忙办一下" },
];

const HOUSEHOLD_SHORT_LABELS: Record<string, string> = {
  taboos: "禁忌偏好",
  pets: "家中宠物",
  homeNotes: "居家须知",
  maintenanceNotes: "维保备注",
  emergencyNote: "紧急联系备注",
};

function newId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function dayLabel(ts: number): string {
  const d = new Date(ts);
  const today = new Date();
  const yesterday = new Date(Date.now() - 24 * 3600 * 1000);
  const same = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  if (same(d, today)) return "今天";
  if (same(d, yesterday)) return "昨天";
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

function timeLabel(ts: number): string {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export interface ConciergeChatStreamProps {
  butlerName: string;
  userId: string | null;
  messages: ConciergeMessage[];
  onMessagesChange: (updater: (msgs: ConciergeMessage[]) => ConciergeMessage[]) => void;
  currentDraft: TalkDraft;
  guidedFields: GuidedField[];
  onDraftChange: (draft: TalkDraft, guidedFields?: GuidedField[]) => void;
  householdSummary: Record<string, string> | null;
  householdGroupId: string | null;
  onMoodStatus: (mood: ButlerMood, label: string) => void;
  onOpenSideChat: (source: ConciergeMessage) => void;
  onSaveBeforeLogin: () => void;
  onOpenFeed: () => void;
  /** 云端主线线程 id（登录同步后回填，游客为 null 时不写云）。 */
  mainThreadId: string | null;
}

export default function ConciergeChatStream({
  butlerName,
  userId,
  messages,
  onMessagesChange,
  currentDraft,
  guidedFields,
  onDraftChange,
  householdSummary,
  householdGroupId,
  onMoodStatus,
  onOpenSideChat,
  onSaveBeforeLogin,
  onOpenFeed,
  mainThreadId,
}: ConciergeChatStreamProps) {
  const [input, setInput] = useState("");
  const [busyApproveId, setBusyApproveId] = useState("");
  const [pendingDepositId, setPendingDepositId] = useState("");
  const [approveFeedback, setApproveFeedback] = useState<Record<string, string>>({});
  const [savedMemoryIds, setSavedMemoryIds] = useState<Set<string>>(new Set());
  const [memoryFeedback, setMemoryFeedback] = useState<Record<string, string>>({});
  const [publishedFor, setPublishedFor] = useState<Record<string, string | null>>({});
  const [lockedByDemand, setLockedByDemand] = useState<Record<string, string>>({});
  const [lockingQuoteId, setLockingQuoteId] = useState("");
  const abortRef = useRef<AbortController | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const publishLockRef = useRef(false);
  const requestIdByMsgRef = useRef<Map<string, string>>(new Map());

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages]);

  useEffect(() => () => abortRef.current?.abort(), []);

  const appendMsg = (msg: ConciergeMessage) => onMessagesChange((msgs) => [...msgs, msg]);
  const patchMsg = (id: string, patch: (m: ConciergeMessage) => ConciergeMessage) =>
    onMessagesChange((msgs) => msgs.map((m) => (m.id === id ? patch(m) : m)));

  /** 云同步追加（登录态）：以本地 id 派生幂等键上云，失败静默（下次刷新/导入可补）。 */
  const syncAppendMessages = (items: ConciergeMessage[]) => {
    if (!userId || !mainThreadId || !items.length) return;
    void fetch("/api/concierge/state", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        appendMessages: items.map((m) => ({
          threadId: mainThreadId,
          role: m.role === "system" ? "system_event" : m.role,
          content: m.content.slice(0, 4000),
          cardType: m.action?.demand || m.action?.memorySuggestion ? "chat_action" : null,
          cardPayload: m.action ?? null,
          sourceEventKey: buildClientMessageEventKey(m.id),
        })),
      }),
    }).catch(() => {});
  };

  const send = async (rawText: string) => {
    const text = rawText.trim();
    if (!text) return;
    setInput("");
    const history = messages
      .filter((m) => m.role === "user" || m.role === "assistant")
      .slice(-8)
      .map((m) => ({ role: m.role === "assistant" ? ("assistant" as const) : ("user" as const), content: m.content }));
    // eslint-disable-next-line react-hooks/purity -- 发送手势内生成消息时间戳，不参与 render 输出
    const userMsg: ConciergeMessage = { id: newId("user"), role: "user", content: text, ts: Date.now() };
    appendMsg(userMsg);
    syncAppendMessages([userMsg]);
    onMoodStatus("listening", "正在听您说，我先对照家里习惯想一想");

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    let assistantId: string | null = null;
    let assistantTs = 0;
    let yieldedText = false;
    let finalContent = "";
    let finalAction: ConciergeActionPayload | null = null;
    const ensureAssistant = (): string => {
      if (!assistantId) {
        assistantId = newId("ai");
        const id = assistantId;
        assistantTs = Date.now();
        appendMsg({ id, role: "assistant", content: "", ts: assistantTs, action: null });
      }
      return assistantId;
    };

    const result = await streamConciergeChat(
      { message: text, history, currentDraft, guidedFields, butlerName, householdSummary },
      {
        onStatus: (step, label) => {
          if (step === "drafting") onMoodStatus("working", label || "正在整理委托卡和待确认事项");
          else onMoodStatus("working", label || "正在对照家里习惯整理需求");
        },
        onDelta: (delta) => {
          yieldedText = true;
          finalContent += delta;
          const id = ensureAssistant();
          patchMsg(id, (m) => ({ ...m, content: m.content + delta }));
        },
        onAction: (payload: ConciergeActionPayload) => {
          finalAction = payload;
          if (!finalContent) finalContent = payload.demand?.question || "已为您整理好，请看下方卡片。";
          const id = ensureAssistant();
          patchMsg(id, (m) => ({
            ...m,
            content: m.content || payload.demand?.question || "已为您整理好，请看下方卡片。",
            action: payload,
          }));
          if (payload.demand) onDraftChange(payload.demand.draft, payload.demand.guidedFields);
        },
        onDone: () => {
          onMoodStatus("ready", "已整理好，您确认一下就行");
        },
      },
      controller.signal,
    );

    if (result.ok) {
      let finalMsg: ConciergeMessage;
      if (!assistantId) {
        // eslint-disable-next-line react-hooks/purity -- 回复落地时生成时间戳，不参与 render 输出
        finalMsg = { id: newId("ai"), role: "assistant", content: `我是${butlerName}，随时都在。您直接说想办的事，我来帮您办。`, ts: Date.now(), action: null };
        appendMsg(finalMsg);
      } else {
        finalMsg = {
          id: assistantId,
          role: "assistant",
          content: finalContent || `我是${butlerName}，随时都在。您直接说想办的事，我来帮您办。`,
          ts: assistantTs,
          action: finalAction,
        };
      }
      syncAppendMessages([finalMsg]);
      window.setTimeout(() => onMoodStatus("idle", "随时找我，我都在"), 1200);
      return;
    }
    if (result.aborted) {
      if (assistantId && !yieldedText) {
        onMessagesChange((msgs) => msgs.filter((m) => m.id !== assistantId));
      }
      onMoodStatus("idle", "已停下上一条回复，您继续说");
      return;
    }
    const id = ensureAssistant();
    patchMsg(id, (m) => ({ ...m, content: m.content || result.error || "这条没回上，请再说一次。" }));
    onMoodStatus("idle", "这条没回上，您再说一次");
  };

  const sendGuidedChoice = (field: GuidedField, option: string) => {
    const nextGuided = guidedFields.map((g) => (g.key === field.key ? { ...g, value: option } : g));
    onDraftChange(currentDraft, nextGuided);
    void send(`关于「${field.question}」，选${option}`);
  };

  const sendPreset = (text: string, draftPatch: Partial<TalkDraft>) => {
    onDraftChange({ ...currentDraft, ...draftPatch }, guidedFields);
    void send(text);
  };

  const saveMemory = async (msg: ConciergeMessage) => {
    const suggestion = msg.action?.memorySuggestion;
    if (!suggestion) return;
    if (!userId) {
      onSaveBeforeLogin();
      window.location.assign(`/?auth=open&next=${encodeURIComponent("/concierge")}`);
      return;
    }
    if (!householdGroupId) {
      setMemoryFeedback((prev) => ({ ...prev, [msg.id]: "请先在家庭记忆里新建家庭档案，再存这条偏好。" }));
      return;
    }
    try {
      const res = await fetch("/api/household/shared", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          accountGroupId: householdGroupId,
          sharedAssets: { [suggestion.key]: suggestion.value },
        }),
      });
      const j = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setMemoryFeedback((prev) => ({ ...prev, [msg.id]: `没存进去：${j.error || "请稍后再试"}` }));
        return;
      }
      setSavedMemoryIds((prev) => new Set(prev).add(msg.id));
      setMemoryFeedback((prev) => ({ ...prev, [msg.id]: "已存进家庭记忆，以后办事我都会注意。" }));
    } catch {
      setMemoryFeedback((prev) => ({ ...prev, [msg.id]: "网络不太顺畅，没存进去，请稍后再试。" }));
    }
  };

  const doPublish = async (msg: ConciergeMessage, demand: DemandActionPayload, withDeposit: boolean) => {
    if (publishLockRef.current) return;
    publishLockRef.current = true;
    setBusyApproveId(msg.id);
    setApproveFeedback((prev) => ({ ...prev, [msg.id]: "正在发起委托，请稍候" }));
    try {
      let depositId: string | null = null;
      if (withDeposit) {
        const pr = await fetch("/api/demands/publish-deposit", { method: "POST" });
        const pj = (await pr.json().catch(() => null)) as { deposit?: { id?: string }; reason?: string } | null;
        if (!pr.ok || !pj?.deposit?.id) {
          setApproveFeedback((prev) => ({ ...prev, [msg.id]: `发布失败：${pj?.reason || "诚意金缴纳失败，请稍后再试"}` }));
          return;
        }
        depositId = pj.deposit.id;
      }
      let requestId = requestIdByMsgRef.current.get(msg.id);
      if (!requestId) {
        requestId = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID().slice(0, 80) : newId("concierge-req");
        requestIdByMsgRef.current.set(msg.id, requestId);
      }
      const body = await buildDemandBodyFromDraft(demand.draft, {
        clientRequestId: requestId,
        extras: {
          guidedFields: demand.guidedFields,
          suggestedStages: demand.suggestedStages,
          liveProtocolPreview: demand.liveProtocolPreview ?? null,
          onlineOnly: demand.draft.onlineOnly ?? demand.draft.deliveryMode === "online",
        },
      });
      const res = await fetch("/api/demands", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(depositId ? { ...body, publishDepositId: depositId } : body),
      });
      const j = (await res.json().catch(() => ({}))) as {
        error?: string;
        reason?: string;
        message?: string;
        code?: string;
        demandId?: string | null;
      };
      if (!res.ok) {
        const hint = j.code === "VERIFICATION_REQUIRED" ? "请先完成实名认证后再发起委托。" : j.reason || j.message || j.error || "请稍后重试";
        setApproveFeedback((prev) => ({ ...prev, [msg.id]: `发布失败：${hint}` }));
        return;
      }
      setPendingDepositId("");
      const newMsgId = newId("ai-published");
      // eslint-disable-next-line react-hooks/purity -- 发布成功回调内生成时间戳，不参与 render 输出
      const publishedMsg: ConciergeMessage = { id: newMsgId, role: "assistant", content: "已为您正式发起委托并启动周边派单，服务方接单后会第一时间通知您。我会持续盯着进度，有新动静就告诉您。", ts: Date.now(), action: null };
      appendMsg(publishedMsg);
      syncAppendMessages([publishedMsg]);
      setPublishedFor((prev) => ({ ...prev, [newMsgId]: j.demandId ?? null }));
      setApproveFeedback((prev) => ({ ...prev, [msg.id]: "已发起成功" }));
      onMoodStatus("ready", "委托已发出，我会盯着进度");
    } catch {
      setApproveFeedback((prev) => ({ ...prev, [msg.id]: "发布请求失败，请检查网络后重试。" }));
    } finally {
      publishLockRef.current = false;
      setBusyApproveId("");
    }
  };

  const approve = async (msg: ConciergeMessage) => {
    const demand = msg.action?.demand;
    if (!demand || publishLockRef.current) return;
    if (!userId) {
      onSaveBeforeLogin();
      window.location.assign(`/?auth=open&next=${encodeURIComponent("/concierge")}`);
      return;
    }
    try {
      const r = await fetch("/api/demands/publish-quota");
      const q = (await r.json().catch(() => null)) as { depositRequired?: boolean } | null;
      if (r.ok && q?.depositRequired) {
        setPendingDepositId(msg.id);
        return;
      }
    } catch {
      /* 配额查询失败按无需诚意金继续，服务端仍会兜底 */
    }
    void doPublish(msg, demand, false);
  };

  /** 候选审批锁定：走既有 select-quote 原子选标，成功后原地切换合同直达并追加主线记录。 */
  const lockQuote = async (payload: CandidateApprovalPayload, quote: CandidateQuoteLite) => {
    if (lockingQuoteId || lockedByDemand[payload.demandId]) return;
    setLockingQuoteId(quote.quoteId);
    try {
      const res = await fetch(`/api/demands/${payload.demandId}/select-quote`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ quoteId: quote.quoteId }),
      });
      const j = (await res.json().catch(() => ({}))) as { contractId?: string; reason?: string; error?: string };
      if (!res.ok || !j.contractId) {
        setApproveFeedback((prev) => ({ ...prev, [payload.demandId]: `锁定失败：${j.reason || j.error || "请稍后再试"}` }));
        return;
      }
      setLockedByDemand((prev) => ({ ...prev, [payload.demandId]: j.contractId as string }));
      // eslint-disable-next-line react-hooks/purity -- 锁定成功回调内生成时间戳，不参与 render 输出
      const record: ConciergeMessage = { id: newId("ai-locked"), role: "assistant", content: `已为您锁定${quote.displayName}，合同已生成，点上方卡片的按钮去核对并托管付款吧。`, ts: Date.now(), action: null };
      appendMsg(record);
      syncAppendMessages([record]);
      onMoodStatus("ready", "人选已锁定，合同等您核对付款");
    } catch {
      setApproveFeedback((prev) => ({ ...prev, [payload.demandId]: "锁定失败：网络不太顺畅，请稍后再试。" }));
    } finally {
      setLockingQuoteId("");
    }
  };

  const householdPreferenceLines = householdSummary
    ? Object.entries(householdSummary)
        .filter(([key]) => key !== "address" && HOUSEHOLD_SHORT_LABELS[key])
        .map(([key, value]) => `${HOUSEHOLD_SHORT_LABELS[key]}：${value.slice(0, 40)}`)
    : [];

  return (
    <section data-testid="concierge-chat-stream" className="flex min-h-[420px] flex-col rounded-3xl border border-[var(--color-duo-swan)] bg-white" aria-label="管家主对话">
      <div ref={scrollRef} data-testid="concierge-chat-scroll" className="min-h-0 flex-1 space-y-3 overflow-y-auto px-3 py-4 sm:px-4">
        {messages.length === 0 && (
          <div data-testid="concierge-empty-state" className="space-y-3">
            <div className="flex justify-start">
              <p className="max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-bl-lg bg-[var(--color-duo-polar)] px-3 py-2 text-base text-[var(--color-duo-eel)]">
                {`我是${butlerName}，今天想办点什么？我先确认需求，整理成委托卡给您拍板，不用自己填大表单。`}
              </p>
            </div>
            <div className="flex flex-wrap gap-2 pl-1">
              {INSPIRATIONS.map((item) => (
                <button
                  key={item.label}
                  type="button"
                  data-testid="concierge-inspiration"
                  onClick={() => void send(item.prompt)}
                  className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full border border-[var(--color-duo-swan)] bg-white px-3.5 text-sm font-bold text-[var(--color-duo-blue-ink)] hover:bg-[var(--color-duo-blue-mist)]"
                  style={{ transition: TRANSITION }}
                >
                  <Lightbulb className="size-4" aria-hidden="true" />
                  {item.label}
                </button>
              ))}
            </div>
          </div>
        )}

        {messages.map((msg, idx) => {
          const label = dayLabel(msg.ts);
          const prevMsg = idx > 0 ? messages[idx - 1] : undefined;
          const showSeparator = !prevMsg || label !== dayLabel(prevMsg.ts);
          const demand = msg.action?.demand ?? null;
          const candidateApproval = msg.action?.candidateApproval ?? null;
          const contractReady = msg.action?.contractReady ?? null;
          const memory = msg.action?.memorySuggestion ?? null;
          const publishedDemandId = publishedFor[msg.id];
          const isPublishedBubble = msg.id in publishedFor;
          return (
            <div key={msg.id} className="space-y-2">
              {showSeparator && (
                <p className="flex justify-center" data-testid="concierge-day-separator">
                  <span className="rounded-full bg-[var(--color-duo-polar)] px-3 py-1 text-xs text-[var(--color-duo-wolf)]">{label}</span>
                </p>
              )}
              {msg.role === "system" ? (
                <p className="flex justify-center">
                  <span className="max-w-[92%] whitespace-pre-wrap rounded-2xl bg-[var(--color-duo-blue-mist)] px-3 py-2 text-center text-sm text-[var(--color-duo-blue-ink)]">{msg.content}</span>
                </p>
              ) : msg.role === "user" ? (
                <div className="flex flex-col items-end gap-1">
                  <p className="max-w-[88%] whitespace-pre-wrap rounded-2xl rounded-br-lg bg-[var(--color-duo-green-light)] px-3 py-2 text-base text-[var(--color-duo-eel)] sm:max-w-[75%]">
                    {msg.content}
                  </p>
                  <span className="text-[10px] leading-none text-[var(--color-duo-hare)]">{timeLabel(msg.ts)}</span>
                </div>
              ) : (
                <div className="flex flex-col items-start gap-1">
                  <div className="flex max-w-[92%] gap-2 sm:max-w-[85%]">
                    <span
                      aria-hidden="true"
                      className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--color-duo-green-light)] text-sm font-black text-[var(--color-duo-green-ink)]"
                    >
                      {butlerName.charAt(0) || "管"}
                    </span>
                    <p className="whitespace-pre-wrap rounded-2xl rounded-bl-lg bg-[var(--color-duo-polar)] px-3 py-2 text-base text-[var(--color-duo-eel)]">
                      {msg.content || "正在整理回复"}
                    </p>
                  </div>
                  <span className="pl-11 text-[10px] leading-none text-[var(--color-duo-hare)]">{timeLabel(msg.ts)}</span>

                  {memory && (
                    <div
                      data-testid="concierge-memory-card"
                      className="ml-0 w-full max-w-[560px] rounded-2xl border border-[var(--color-duo-blue)] bg-[var(--color-duo-blue-mist)] p-3 sm:ml-11"
                    >
                      <p className="flex items-center gap-1.5 text-sm font-black text-[var(--color-duo-blue-ink)]">
                        <ShieldCheck className="size-4" aria-hidden="true" />
                        家庭记忆建议 · {memory.label}
                      </p>
                      <p className="mt-1 whitespace-pre-wrap text-sm text-[var(--color-duo-eel)]">{memory.value}</p>
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          data-testid="concierge-memory-save"
                          disabled={savedMemoryIds.has(msg.id)}
                          onClick={() => void saveMemory(msg)}
                          className="inline-flex min-h-[44px] items-center gap-1.5 rounded-2xl bg-[var(--color-duo-blue)] px-4 text-sm font-bold text-white disabled:opacity-50"
                          style={{ transition: TRANSITION }}
                        >
                          {savedMemoryIds.has(msg.id) ? <Check className="size-4" aria-hidden="true" /> : null}
                          存进家庭记忆
                        </button>
                        {memoryFeedback[msg.id] && <span className="text-xs text-[var(--color-duo-blue-ink)]">{memoryFeedback[msg.id]}</span>}
                      </div>
                    </div>
                  )}

                  {candidateApproval && (
                    <div className="w-full max-w-[560px] space-y-1.5 sm:ml-11">
                      <CandidateApprovalCard
                        key={`${candidateApproval.demandId}:${candidateApproval.topQuoteId}:${candidateApproval.quoteCount}`}
                        payload={candidateApproval}
                        lockedContractId={
                          lockedByDemand[candidateApproval.demandId] ??
                          messages.find((m) => m.action?.contractReady?.demandId === candidateApproval.demandId)?.action?.contractReady?.contractId ??
                          null
                        }
                        busy={!!lockingQuoteId}
                        onLock={(quote) => void lockQuote(candidateApproval, quote)}
                        onOpenSideChat={() => onOpenSideChat(msg)}
                      />
                      {approveFeedback[candidateApproval.demandId] && (
                        <p className="text-sm text-[var(--color-duo-wolf)]">{approveFeedback[candidateApproval.demandId]}</p>
                      )}
                    </div>
                  )}

                  {contractReady && <ContractReadyCard payload={contractReady} />}

                  {demand && (
                    <DemandApprovalCard
                      demand={demand}
                      householdPreferenceLines={householdPreferenceLines}
                      busy={busyApproveId === msg.id}
                      depositPending={pendingDepositId === msg.id}
                      feedback={approveFeedback[msg.id]}
                      onGuidedChoice={sendGuidedChoice}
                      onPreset={sendPreset}
                      onAdjust={() => {
                        onMoodStatus("listening", "好，您补充条件，我来重新核对");
                        inputRef.current?.focus();
                      }}
                      onApprove={() => void approve(msg)}
                      onConfirmDeposit={() => void doPublish(msg, demand, true)}
                      onCancelDeposit={() => setPendingDepositId("")}
                    />
                  )}

                  {isPublishedBubble && (
                    <div className="ml-0 flex flex-wrap gap-2 sm:ml-11" data-testid="concierge-published-links">
                      <Link
                        href={publishedDemandId ? `/workspace/orders?highlight=${encodeURIComponent(publishedDemandId)}` : "/workspace/orders"}
                        data-testid="concierge-published-orders-link"
                        className="inline-flex min-h-[44px] items-center rounded-2xl bg-[var(--color-duo-green)] px-4 text-sm font-bold text-[var(--color-duo-eel)]"
                      >
                        查看委托进度
                      </Link>
                      <button
                        type="button"
                        data-testid="concierge-published-feed-btn"
                        onClick={onOpenFeed}
                        className="inline-flex min-h-[44px] items-center rounded-2xl border border-[var(--color-duo-swan)] bg-white px-4 text-sm font-bold text-[var(--color-duo-blue-ink)]"
                        style={{ transition: TRANSITION }}
                      >
                        看动态简报
                      </button>
                    </div>
                  )}

                  <button
                    type="button"
                    data-testid="concierge-side-chat-btn"
                    onClick={() => onOpenSideChat(msg)}
                    className="ml-0 inline-flex min-h-[36px] items-center gap-1 rounded-full px-2 text-xs font-bold text-[var(--color-duo-blue-ink)] hover:bg-[var(--color-duo-blue-mist)] sm:ml-11"
                    style={{ transition: TRANSITION }}
                  >
                    <MessageSquare className="size-3.5" aria-hidden="true" />
                    拆出旁支小窗深聊
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </div>

      <form
        className="border-t border-[var(--color-duo-swan)] px-3 py-3 sm:px-4"
        onSubmit={(e) => {
          e.preventDefault();
          void send(input);
        }}
      >
        <div className="flex items-end gap-2">
          <label htmlFor="concierge-chat-input" className="sr-only">
            和管家说说想办的事
          </label>
          <textarea
            id="concierge-chat-input"
            ref={inputRef}
            data-testid="concierge-chat-input"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void send(input);
              }
            }}
            rows={2}
            placeholder={`和${butlerName}说说想办的事，例如：明天下午找人上门保洁，预算三百左右`}
            className="min-h-[52px] flex-1 resize-none rounded-2xl border border-[var(--color-duo-swan)] bg-white px-3 py-2.5 text-base text-[var(--color-duo-eel)] outline-none focus:border-[var(--color-duo-blue)]"
          />
          <button
            type="submit"
            data-testid="concierge-send-btn"
            disabled={!input.trim()}
            aria-label="发送给管家"
            className="inline-flex min-h-[52px] min-w-[52px] items-center justify-center rounded-2xl bg-[var(--color-duo-green)] text-[var(--color-duo-eel)] disabled:opacity-40"
            style={{ transition: TRANSITION }}
          >
            <Send className="size-5" aria-hidden="true" />
          </button>
        </div>
        <p className="mt-1.5 text-xs text-[var(--color-duo-hare)]">回复还没结束也能继续发，我会接上您最新的一句补充。</p>
      </form>
    </section>
  );
}
