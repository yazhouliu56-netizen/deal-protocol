"use client";

/**
 * 小肥肥 AI 管家工作台渲染壳（第 4 切片瘦身）：状态与同步逻辑全部收进
 * useConciergeWorkspace，本文件只负责五房间 + 家庭记忆的布局分发。
 */
import ButlerAvatarStage from "./ButlerAvatarStage";
import ConciergeChatStream from "./ConciergeChatStream";
import ConciergeFeedPanel from "./ConciergeFeedPanel";
import ConciergeGoalsPanel from "./ConciergeGoalsPanel";
import ConciergeIdeasPanel from "./ConciergeIdeasPanel";
import ConciergeSpacesPanel from "./ConciergeSpacesPanel";
import HouseholdMemoryDrawer from "./HouseholdMemoryDrawer";
import SideChatDrawer from "./SideChatDrawer";
import { useConciergeWorkspace } from "./useConciergeWorkspace";

export default function ConciergeWorkspace() {
  const {
    userId, sessionLoading, butlerName, mood, statusLabel, steps, activeTab, setActiveTab,
    onRename, onResetDraft, preferFixedProvider, onTogglePreferFixed, messages, setMessages,
    currentDraft, guidedFields, onDraftChange, chatHouseholdSummary, householdGroupId,
    onMoodStatus, onOpenSideChat, saveBeforeLogin, mainThreadId, onUseIdea, onCreateGoalFromIdea,
    goalPrefill, onGoalTriggered, sideTopics, activeSideId, setActiveSideId, sideOpen, setSideOpen,
    createTopic, onAppendSideMessages, onDeleteTopic, onBringBack, onSyncSideMessage, onHouseholdChange,
    onToolTraceTrace, toolTraceCount,
  } = useConciergeWorkspace();

  return (
    <div data-testid="concierge-workspace" className="space-y-4">
      <ButlerAvatarStage
        butlerName={butlerName}
        mood={mood}
        statusLabel={statusLabel}
        steps={steps}
        activeTab={activeTab}
        onTabChange={setActiveTab}
        onOpenMemory={() => setActiveTab("memory")}
        onRename={onRename}
        onResetDraft={onResetDraft}
        toolTraceCount={toolTraceCount}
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
              onToolTrace={onToolTraceTrace}
            />
          )}
          {activeTab === "ideas" && (
            <ConciergeIdeasPanel userId={userId} sessionLoading={sessionLoading} onUseIdea={onUseIdea} onCreateGoal={onCreateGoalFromIdea} />
          )}
          {activeTab === "goals" && (
            <ConciergeGoalsPanel userId={userId} sessionLoading={sessionLoading} prefill={goalPrefill} onTriggered={onGoalTriggered} />
          )}
          {activeTab === "spaces" && (
            <ConciergeSpacesPanel userId={userId} sessionLoading={sessionLoading} />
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
