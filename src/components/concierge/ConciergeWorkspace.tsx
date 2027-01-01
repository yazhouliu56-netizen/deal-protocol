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
import { defaultPersistedState, loadState, migrateGuestToUser, saveState } from "@/lib/concierge/storage";
import type {
  ButlerMood,
  ConciergeMessage,
  ConciergePersistedState as PersistedStateView,
  ConciergeTab,
  SideTopic,
} from "@/lib/concierge/types";
import ButlerAvatarStage, { type ButlerStep } from "./ButlerAvatarStage";
import ConciergeChatStream from "./ConciergeChatStream";
import ConciergeFeedPanel from "./ConciergeFeedPanel";
import HouseholdMemoryDrawer from "./HouseholdMemoryDrawer";
import SideChatDrawer from "./SideChatDrawer";

function newId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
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
  }, []);

  // 水合：会话落定后按作用域加载；登录出现时先把游客态迁入用户键再水合。
  useEffect(() => {
    if (sessionLoading) return;
    const scope = userId ?? "guest";
    if (hydratedScope === scope) return;
    const t = window.setTimeout(() => {
      const st = userId ? migrateGuestToUser(userId) ?? loadState(userId) : loadState(null);
      applyState(st ?? defaultPersistedState());
      setHydratedScope(scope);
    }, 0);
    return () => window.clearTimeout(t);
  }, [sessionLoading, userId, hydratedScope, applyState]);

  // 持久化：水合完成后每次状态变化落盘（按当前水合作用域隔离）。
  useEffect(() => {
    if (!hydratedScope) return;
    saveState(hydratedScope === "guest" ? null : hydratedScope, stateRef.current);
  }, [hydratedScope, butlerName, messages, sideTopics, currentDraft, guidedFields, householdGroupId]);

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
      const topic: SideTopic = {
        id,
        title: (title?.trim() || "新话题").slice(0, 24),
        sourceMessageId: source?.id ?? null,
        messages: source && source.content.trim()
          ? [{ id: newId("side-seed"), role: "assistant", content: source.content, ts: source.ts }]
          : [],
        createdAt: Date.now(),
      };
      setSideTopics((prev) => [...prev, topic].slice(-20));
      setActiveSideId(id);
      setSideOpen(true);
      return id;
    },
    [],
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
      setSideTopics((prev) => {
        const next = prev.filter((t) => t.id !== topicId);
        setActiveSideId(next[next.length - 1]?.id ?? null);
        return next;
      });
    },
    [],
  );

  const onBringBack = useCallback(
    (topicId: string) => {
      const topic = sideTopics.find((t) => t.id === topicId);
      const last = topic ? [...topic.messages].reverse().find((m) => m.role === "assistant" && m.content.trim()) : undefined;
      if (last) {
        setMessages((prev) => [
          ...prev,
          { id: newId("sys-bringback"), role: "system" as const, content: `旁支小窗结论已带回主线：${last.content}`, ts: Date.now() },
        ]);
      }
      setActiveTab("chat");
      setSideOpen(false);
    },
    [sideTopics],
  );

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
            />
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
        />
      )}
    </div>
  );
}
