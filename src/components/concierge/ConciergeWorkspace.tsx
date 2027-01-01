"use client";

/**
 * 小肥肥 AI 管家工作台编排（第 1 切片）：持有跨子模块共享状态——管家昵称、主线消息、
 * 旁支话题、当前草稿/引导、家庭摘要与心情状态；按 userId||guest 隔离持久化，
 * 登录态出现时把游客本地态平滑迁入用户键（对应「先存本地、登录回跳自动恢复」）。
 * 桌面端右侧常驻家庭记忆侧栏，移动端走页签切换。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { emptyDraft, type GuidedField, type TalkDraft } from "@/base/order/publish-draft";
import { useSession } from "@/components/SessionProvider";
import { maskPublicArea } from "@/lib/demand/public-area";
import {
  clearState,
  defaultPersistedState,
  hasPersistedContent,
  loadState,
  migrateGuestToUser,
  saveState,
} from "@/lib/concierge/storage";
import { buildClientMessageEventKey, summarizeCandidateApproval } from "@/lib/concierge/logic";
import { useRealtimeSync } from "@/lib/realtime/useRealtimeSync";
import type {
  ButlerMood,
  CandidateApprovalPayload,
  ConciergeActionPayload,
  ConciergeCloudMessage,
  ConciergeCloudState,
  ConciergeIdea,
  ConciergeMessage,
  ConciergePersistedState as PersistedStateView,
  ConciergeTab,
  ContractReadyPayload,
  GoalDueProposalPayload,
  SideTopic,
} from "@/lib/concierge/types";
import ButlerAvatarStage, { type ButlerStep } from "./ButlerAvatarStage";
import ConciergeChatStream from "./ConciergeChatStream";
import ConciergeFeedPanel from "./ConciergeFeedPanel";
import ConciergeIdeasPanel from "./ConciergeIdeasPanel";
import ConciergeGoalsPanel, { type GoalPrefill } from "./ConciergeGoalsPanel";
import HouseholdMemoryDrawer from "./HouseholdMemoryDrawer";
import SideChatDrawer from "./SideChatDrawer";

function newId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/** 云端消息 → 本地消息：client: 前缀事件键还原本地 id（刷新去重），后台事件卡转本地 action。 */
function convertCloudMessage(m: ConciergeCloudMessage): ConciergeMessage {
  let action: ConciergeActionPayload | null = null;
  if (m.cardType === "candidate_approval" && m.cardPayload) {
    action = { candidateApproval: m.cardPayload as CandidateApprovalPayload };
  } else if (m.cardType === "contract_ready" && m.cardPayload) {
    action = { contractReady: m.cardPayload as ContractReadyPayload };
  } else if (m.cardType === "goal_due_proposal" && m.cardPayload) {
    action = { goalDueProposal: m.cardPayload as GoalDueProposalPayload };
  } else if (m.cardPayload && typeof m.cardPayload === "object") {
    action = m.cardPayload as ConciergeActionPayload;
  }
  // 带卡片负载的后台事件按 assistant 气泡渲染（否则 system 分支只显文本、卡片不可达）；
  // 纯文本系统消息（旁支结论带回等）保持 system 居中样式。
  const role = m.role === "system_event" ? (action ? "assistant" : "system") : m.role;
  const clientId = m.sourceEventKey?.startsWith("client:") ? m.sourceEventKey.slice(7) : null;
  return { id: clientId || `cloud:${m.id}`, role, content: m.content, ts: Date.parse(m.createdAt) || 0, action };
}

/** 静默刷新合并：按 id 去重（本地补 action），整体按时间升序，绝不删本地消息。 */
function mergeCloudMessages(local: ConciergeMessage[], incoming: ConciergeMessage[]): ConciergeMessage[] {
  const byId = new Map(local.map((m) => [m.id, m]));
  for (const m of incoming) {
    const existing = byId.get(m.id);
    if (!existing) byId.set(m.id, m);
    else if (!existing.action && m.action) byId.set(m.id, { ...existing, action: m.action });
  }
  return [...byId.values()].sort((a, b) => a.ts - b.ts);
}

async function fetchCloudState(): Promise<ConciergeCloudState | null> {
  const res = await fetch("/api/concierge/state", { cache: "no-store" });
  if (!res.ok) return null;
  const j = (await res.json().catch(() => null)) as { state?: ConciergeCloudState } | null;
  return j?.state ?? null;
}

export default function ConciergeWorkspace() {
  const { user, loading: sessionLoading } = useSession();
  const userId = user?.id ?? null;

  const [butlerName, setButlerName] = useState("小肥肥");
  const [messages, setMessages] = useState<ConciergeMessage[]>([]);
  const [sideTopics, setSideTopics] = useState<SideTopic[]>([]);
  const [activeSideId, setActiveSideId] = useState<string | null>(null);
  const [sideOpen, setSideOpen] = useState(false);
  const [currentDraft, setCurrentDraft] = useState<TalkDraft>(() => emptyDraft());
  const [guidedFields, setGuidedFields] = useState<GuidedField[]>([]);
  const [householdGroupId, setHouseholdGroupId] = useState<string | null>(null);
  const [householdSummary, setHouseholdSummary] = useState<Record<string, string> | null>(null);
  const [mood, setMood] = useState<ButlerMood>("idle");
  const [statusLabel, setStatusLabel] = useState("随时都在，主人有事儿尽管说");
  const [activeTab, setActiveTab] = useState<ConciergeTab>("chat");
  const [hydratedScope, setHydratedScope] = useState("");
  const [preferFixedProvider, setPreferFixedProvider] = useState(true);
  const [goalPrefill, setGoalPrefill] = useState<GoalPrefill | null>(null);
  const [mainThreadId, setMainThreadId] = useState<string | null>(null);
  const refreshInFlightRef = useRef(false);

  const stateRef = useRef<PersistedStateView>(defaultPersistedState());
  useEffect(() => {
    stateRef.current = {
      version: 1,
      butlerName,
      messages,
      sideTopics,
      currentDraft,
      guidedFields,
      householdGroupId,
      preferFixedProvider,
      mainThreadId,
    };
  });

  const applyState = useCallback((st: PersistedStateView) => {
    setButlerName(st.butlerName);
    setMessages(st.messages);
    setSideTopics(st.sideTopics);
    setActiveSideId(st.sideTopics[st.sideTopics.length - 1]?.id ?? null);
    setCurrentDraft(st.currentDraft);
    setGuidedFields(st.guidedFields);
    setHouseholdGroupId(st.householdGroupId);
    setPreferFixedProvider(st.preferFixedProvider !== false);
    setMainThreadId(st.mainThreadId ?? null);
  }, []);

  /** 云端状态全量应用（登录水合真源）：线程/消息按 kind 分流，旁支带云端线程 id。 */
  const applyCloudState = useCallback((cloud: ConciergeCloudState) => {
    setButlerName(cloud.butlerName);
    setPreferFixedProvider(cloud.preferFixedProvider !== false);
    setHouseholdGroupId(cloud.householdGroupId);
    setCurrentDraft(
      cloud.currentDraft && typeof cloud.currentDraft === "object" ? (cloud.currentDraft as TalkDraft) : emptyDraft(),
    );
    setGuidedFields(Array.isArray(cloud.guidedFields) ? cloud.guidedFields : []);
    setMainThreadId(cloud.mainThreadId);
    const mainThread =
      cloud.threads.find((t) => t.id === cloud.mainThreadId) ?? cloud.threads.find((t) => t.kind === "main");
    setMessages((mainThread?.messages ?? []).map(convertCloudMessage));
    const topics: SideTopic[] = cloud.threads
      .filter((t) => t.kind === "side")
      .map((t) => ({
        id: t.id,
        title: t.title,
        sourceMessageId: null,
        messages: t.messages.map(convertCloudMessage),
        createdAt: Date.parse(t.createdAt) || 0,
        cloudThreadId: t.id,
      }));
    setSideTopics(topics);
    setActiveSideId((prev) => (prev && topics.some((t) => t.id === prev) ? prev : (topics[topics.length - 1]?.id ?? null)));
  }, []);

  // 水合：游客走本地；登录优先云端真源，云端主线为空且本地有残留时先幂等导入再以云端回灌为准。
  useEffect(() => {
    if (sessionLoading) return;
    const scope = userId ?? "guest";
    if (hydratedScope === scope) return;
    const t = window.setTimeout(() => {
      void (async () => {
        if (!userId) {
          applyState(loadState(null) ?? defaultPersistedState());
          setHydratedScope(scope);
          return;
        }
        try {
          const guest = loadState(null);
          const localUser = loadState(userId);
          const peek = await fetchCloudState();
          if (!peek) throw new Error("cloud state unavailable");
          const cloudMainCount = peek.threads.find((th) => th.id === peek.mainThreadId)?.messages.length ?? 0;
          const importSource = hasPersistedContent(guest) ? guest : hasPersistedContent(localUser) ? localUser : null;
          if (cloudMainCount === 0 && importSource) {
            const putRes = await fetch("/api/concierge/state", {
              method: "PUT",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ importGuest: importSource }),
            });
            const putJson = (await putRes.json().catch(() => null)) as { state?: ConciergeCloudState } | null;
            if (putJson?.state) {
              applyCloudState(putJson.state);
              if (importSource === guest) clearState(null);
            } else {
              applyCloudState(peek);
            }
          } else {
            applyCloudState(peek);
          }
        } catch {
          applyState(migrateGuestToUser(userId) ?? loadState(userId) ?? defaultPersistedState());
        }
        setHydratedScope(scope);
      })();
    }, 0);
    return () => window.clearTimeout(t);
  }, [sessionLoading, userId, hydratedScope, applyState, applyCloudState]);

  // 持久化：水合完成后每次状态变化落盘（按当前水合作用域隔离）。
  useEffect(() => {
    if (!hydratedScope) return;
    saveState(hydratedScope === "guest" ? null : hydratedScope, stateRef.current);
  }, [hydratedScope, butlerName, messages, sideTopics, currentDraft, guidedFields, householdGroupId, preferFixedProvider, mainThreadId]);

  // 云端偏好同步：登录水合后改名/开关/草稿变化防抖 400ms 写回 concierge_workspaces。
  useEffect(() => {
    if (!userId || hydratedScope !== userId) return;
    const t = window.setTimeout(() => {
      void fetch("/api/concierge/state", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ butlerName, preferFixedProvider, currentDraft, guidedFields, householdGroupId }),
      }).catch(() => {});
    }, 400);
    return () => window.clearTimeout(t);
  }, [userId, hydratedScope, butlerName, preferFixedProvider, currentDraft, guidedFields, householdGroupId]);

  /** 静默刷新：Realtime/可见性/轮询触发，只合并新消息与旁支，不覆盖正在编辑的草稿。 */
  const silentRefresh = useCallback(async () => {
    if (!userId || hydratedScope !== userId || refreshInFlightRef.current) return;
    refreshInFlightRef.current = true;
    try {
      const cloud = await fetchCloudState();
      if (!cloud) return;
      const mainThread = cloud.threads.find((th) => th.id === cloud.mainThreadId) ?? cloud.threads.find((th) => th.kind === "main");
      const converted = (mainThread?.messages ?? []).map(convertCloudMessage);
      const existingIds = new Set(stateRef.current.messages.map((m) => m.id));
      const hasNewCard = converted.some(
        (m) => !existingIds.has(m.id) && (!!m.action?.candidateApproval || !!m.action?.contractReady || !!m.action?.goalDueProposal),
      );
      setMessages((prev) => mergeCloudMessages(prev, converted));
      setSideTopics((prev) => {
        const byCloudId = new Map(prev.filter((t) => t.cloudThreadId).map((t) => [t.cloudThreadId as string, t]));
        let next = prev.map((t) => {
          if (!t.cloudThreadId) return t;
          const cloudTopic = cloud.threads.find((th) => th.id === t.cloudThreadId);
          return cloudTopic ? { ...t, title: cloudTopic.title, messages: mergeCloudMessages(t.messages, cloudTopic.messages.map(convertCloudMessage)) } : t;
        });
        for (const th of cloud.threads.filter((x) => x.kind === "side")) {
          if (!byCloudId.has(th.id)) {
            next = [
              ...next,
              { id: th.id, title: th.title, sourceMessageId: null, messages: th.messages.map(convertCloudMessage), createdAt: Date.parse(th.createdAt) || 0, cloudThreadId: th.id },
            ];
          }
        }
        return next.slice(-20);
      });
      if (cloud.mainThreadId) setMainThreadId(cloud.mainThreadId);
      if (hasNewCard) {
        setMood("ready");
        setStatusLabel("小肥肥为您备好了新进展，去主线看看");
      }
    } catch {
      /* 静默刷新失败不打扰当前会话 */
    } finally {
      refreshInFlightRef.current = false;
    }
  }, [userId, hydratedScope]);

  useRealtimeSync({
    channelName: `concierge-cloud:${userId ?? "anon"}`,
    subscriptions: userId
      ? [
          { table: "concierge_messages", filter: `user_id=eq.${userId}` },
          { table: "concierge_threads", filter: `user_id=eq.${userId}` },
        ]
      : [],
    onChange: () => void silentRefresh(),
    enabled: !!userId && hydratedScope === userId,
  });

  useEffect(() => {
    if (!userId) return;
    const onVisible = () => {
      if (document.visibilityState === "visible") void silentRefresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    const iv = window.setInterval(() => {
      if (document.visibilityState === "visible") void silentRefresh();
    }, 30_000);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.clearInterval(iv);
    };
  }, [userId, silentRefresh]);

  const saveBeforeLogin = useCallback(() => {
    saveState(userId, stateRef.current);
  }, [userId]);

  const onMoodStatus = useCallback((nextMood: ButlerMood, label: string) => {
    setMood(nextMood);
    setStatusLabel(label);
  }, []);

  const onDraftChange = useCallback((draft: TalkDraft, guided?: GuidedField[]) => {
    setCurrentDraft(draft);
    if (guided) setGuidedFields(guided);
  }, []);

  const onRename = useCallback(
    (name: string) => {
      setButlerName(name);
      setStatusLabel(`${name}这个名字我喜欢，记下了`);
      setMood("ready");
      window.setTimeout(() => setMood((m) => (m === "ready" ? "idle" : m)), 1400);
    },
    [],
  );

  const onResetDraft = useCallback(() => {
    setCurrentDraft(emptyDraft());
    setGuidedFields([]);
    setMood("idle");
    setStatusLabel("当前草稿已暂停重置，咱们从头说新的需求");
  }, []);

  const chatHouseholdSummary = useMemo<Record<string, string> | null>(() => {
    if (!householdSummary) return null;
    const out: Record<string, string> = { ...householdSummary };
    if (out.address) out.address = maskPublicArea(out.address);
    return out;
  }, [householdSummary]);

  const steps = useMemo<ButlerStep[]>(() => {
    const hasPrice = messages.some((m) => !!m.action?.demand?.priceSuggestion);
    const hasPublished = messages.some((m) => m.content.includes("已为您正式发起委托"));
    const busy = mood === "listening" || mood === "working";
    return [
      {
        label: "已核对家庭档案",
        state: householdGroupId ? "done" : busy ? "active" : "pending",
      },
      {
        label: "正在解析类目与禁忌",
        state: busy ? "active" : currentDraft.category ? "done" : "pending",
      },
      {
        label: "测算参考报价",
        state: hasPrice ? "done" : mood === "working" ? "active" : "pending",
      },
      {
        label: hasPublished ? "已正式发起委托" : "等待主人拍板",
        state: hasPublished ? "done" : mood === "ready" ? "active" : "pending",
      },
    ];
  }, [householdGroupId, mood, currentDraft.category, messages]);

  const createTopic = useCallback(
    (title?: string, source?: ConciergeMessage) => {
      const id = newId("side-topic");
      const seedContent = source?.action?.candidateApproval
        ? summarizeCandidateApproval(source.action.candidateApproval)
        : source && source.content.trim()
          ? source.content
          : "";
      const topic: SideTopic = {
        id,
        title: (title?.trim() || "新话题").slice(0, 24),
        sourceMessageId: source?.id ?? null,
        messages: seedContent
          ? [{ id: newId("side-seed"), role: "assistant", content: seedContent, ts: source?.ts ?? Date.now() }]
          : [],
        createdAt: Date.now(),
        cloudThreadId: null,
      };
      setSideTopics((prev) => [...prev, topic].slice(-20));
      setActiveSideId(id);
      setSideOpen(true);
      if (userId) {
        const sourceDemandId =
          source?.action?.candidateApproval?.demandId ?? source?.action?.contractReady?.demandId ?? null;
        void fetch("/api/concierge/state", {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ createSideThread: { title: topic.title, sourceDemandId } }),
        })
          .then(async (res) => {
            const j = (await res.json().catch(() => null)) as { thread?: { id?: string } } | null;
            if (j?.thread?.id) {
              setSideTopics((prev) => prev.map((t) => (t.id === id ? { ...t, cloudThreadId: j.thread?.id as string } : t)));
            }
          })
          .catch(() => {});
      }
      return id;
    },
    [userId],
  );

  const onTogglePreferFixed = useCallback(() => {
    setPreferFixedProvider((v) => !v);
  }, []);

  /** 旁支消息上云（线程已有云端 id 时以本地 id 幂等键追加）。 */
  const onSyncSideMessage = useCallback(
    (topicId: string, msg: ConciergeMessage) => {
      if (!userId) return;
      const threadId = stateRef.current.sideTopics.find((t) => t.id === topicId)?.cloudThreadId;
      if (!threadId) return;
      void fetch("/api/concierge/state", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          appendMessages: [
            {
              threadId,
              role: msg.role === "system" ? "system_event" : msg.role,
              content: msg.content.slice(0, 4000),
              cardType: msg.action ? "chat_action" : null,
              cardPayload: msg.action ?? null,
              sourceEventKey: buildClientMessageEventKey(msg.id),
            },
          ],
        }),
      }).catch(() => {});
    },
    [userId],
  );

  const onOpenSideChat = useCallback(
    (source: ConciergeMessage) => {
      createTopic(source.content.trim().slice(0, 12) || "深聊这个细节", source);
    },
    [createTopic],
  );

  const onAppendSideMessages = useCallback(
    (topicId: string, updater: (msgs: ConciergeMessage[]) => ConciergeMessage[]) => {
      setSideTopics((prev) => prev.map((t) => (t.id === topicId ? { ...t, messages: updater(t.messages) } : t)));
    },
    [],
  );

  const onDeleteTopic = useCallback(
    (topicId: string) => {
      const cloudThreadId = stateRef.current.sideTopics.find((t) => t.id === topicId)?.cloudThreadId;
      if (userId && cloudThreadId) {
        void fetch("/api/concierge/state", {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ deleteThreadId: cloudThreadId }),
        }).catch(() => {});
      }
      setSideTopics((prev) => {
        const next = prev.filter((t) => t.id !== topicId);
        setActiveSideId(next[next.length - 1]?.id ?? null);
        return next;
      });
    },
    [userId],
  );

  const onBringBack = useCallback(
    (topicId: string) => {
      const topic = sideTopics.find((t) => t.id === topicId);
      const last = topic ? [...topic.messages].reverse().find((m) => m.role === "assistant" && m.content.trim()) : undefined;
      if (last) {
        const backMsg: ConciergeMessage = {
          id: newId("sys-bringback"),
          role: "system",
          content: `旁支小窗结论已带回主线：${last.content}`,
          ts: Date.now(),
        };
        setMessages((prev) => [...prev, backMsg]);
        if (userId && mainThreadId) {
          void fetch("/api/concierge/state", {
            method: "PUT",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              appendMessages: [
                { threadId: mainThreadId, role: "system_event", content: backMsg.content, cardType: null, cardPayload: null, sourceEventKey: buildClientMessageEventKey(backMsg.id) },
              ],
            }),
          }).catch(() => {});
        }
      }
      setActiveTab("chat");
      setSideOpen(false);
    },
    [sideTopics, userId, mainThreadId],
  );

  /** 灵感【马上办】：建议草稿回主线并亮出委托审批卡（登录态同步上云）。 */
  const onUseIdea = useCallback(
    (idea: ConciergeIdea) => {
      setCurrentDraft(idea.suggestedDraft);
      const msg: ConciergeMessage = {
        id: newId("ai-idea"),
        role: "assistant",
        content: `好，就按这个办：${idea.title}。委托卡已经备好，您核对后点发起就行。`,
        ts: Date.now(),
        action: {
          demand: {
            draft: idea.suggestedDraft,
            missing: [],
            question: idea.reason,
            guidedFields: [],
            priceSuggestion: idea.estimatedRange
              ? { minYuan: idea.estimatedRange.minYuan, maxYuan: idea.estimatedRange.maxYuan, recommendedYuan: idea.estimatedRange.recommendedYuan, floorYuan: idea.estimatedRange.minYuan, basis: [] }
              : null,
          },
        },
      };
      setMessages((prev) => [...prev, msg]);
      setActiveTab("chat");
      setMood("ready");
      setStatusLabel("灵感已备成委托卡，请核对确认");
      if (userId && mainThreadId) {
        void fetch("/api/concierge/state", {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            appendMessages: [{ threadId: mainThreadId, role: "assistant", content: msg.content, cardType: "chat_action", cardPayload: msg.action, sourceEventKey: buildClientMessageEventKey(msg.id) }],
          }),
        }).catch(() => {});
      }
    },
    [userId, mainThreadId],
  );

  const onCreateGoalFromIdea = useCallback((idea: ConciergeIdea) => {
    setGoalPrefill({
      title: idea.title,
      category: idea.categoryId ?? idea.categoryName,
      cadence: idea.goalCadence ?? "weekly",
      budgetYuan: idea.suggestedDraft.budgetYuan > 0 ? idea.suggestedDraft.budgetYuan : null,
    });
    setActiveTab("goals");
  }, []);

  const onGoalTriggered = useCallback(() => {
    setActiveTab("chat");
    void silentRefresh();
  }, [silentRefresh]);

  const onHouseholdChange = useCallback((info: { groupId: string | null; summary: Record<string, string> | null }) => {
    setHouseholdGroupId(info.groupId);
    setHouseholdSummary(info.summary);
  }, []);

  return (
    <div data-testid="concierge-workspace" className="space-y-4">
      <ButlerAvatarStage
        butlerName={butlerName}
        mood={mood}
        statusLabel={statusLabel}
        steps={steps}
        activeTab={activeTab}
        onTabChange={setActiveTab}
        onRename={onRename}
        onResetDraft={onResetDraft}
        preferFixedProvider={preferFixedProvider}
        onTogglePreferFixed={onTogglePreferFixed}
      />

      <div className="flex flex-col gap-4 lg:flex-row lg:items-start">
        <div className="min-w-0 flex-1 space-y-4">
          {activeTab === "chat" && (
            <ConciergeChatStream
              butlerName={butlerName}
              userId={userId}
              messages={messages}
              onMessagesChange={(updater) => setMessages(updater)}
              currentDraft={currentDraft}
              guidedFields={guidedFields}
              onDraftChange={onDraftChange}
              householdSummary={chatHouseholdSummary}
              householdGroupId={householdGroupId}
              onMoodStatus={onMoodStatus}
              onOpenSideChat={onOpenSideChat}
              onSaveBeforeLogin={saveBeforeLogin}
              onOpenFeed={() => setActiveTab("feed")}
              mainThreadId={mainThreadId}
            />
          )}
          {activeTab === "ideas" && (
            <ConciergeIdeasPanel userId={userId} sessionLoading={sessionLoading} onUseIdea={onUseIdea} onCreateGoal={onCreateGoalFromIdea} />
          )}
          {activeTab === "goals" && (
            <ConciergeGoalsPanel userId={userId} sessionLoading={sessionLoading} prefill={goalPrefill} onTriggered={onGoalTriggered} />
          )}
          {activeTab === "feed" && (
            <ConciergeFeedPanel
              userId={userId}
              butlerName={butlerName}
              sessionLoading={sessionLoading}
              onGoChat={() => setActiveTab("chat")}
            />
          )}
          {activeTab === "memory" && (
            <div className="lg:hidden">
              <HouseholdMemoryDrawer userId={userId} sessionLoading={sessionLoading} onHouseholdChange={onHouseholdChange} />
            </div>
          )}
        </div>

        <aside className="hidden w-[360px] shrink-0 lg:block" aria-label="家庭记忆侧栏">
          <HouseholdMemoryDrawer userId={userId} sessionLoading={sessionLoading} onHouseholdChange={onHouseholdChange} />
        </aside>
      </div>

      {sideOpen && (
        <SideChatDrawer
          butlerName={butlerName}
          topics={sideTopics}
          activeTopicId={activeSideId}
          currentDraft={currentDraft}
          guidedFields={guidedFields}
          householdSummary={chatHouseholdSummary}
          onClose={() => setSideOpen(false)}
          onCreateTopic={(title) => createTopic(title)}
          onSelectTopic={setActiveSideId}
          onDeleteTopic={onDeleteTopic}
          onAppendMessages={onAppendSideMessages}
          onBringBack={onBringBack}
          onSyncMessage={onSyncSideMessage}
        />
      )}
    </div>
  );
}
