"use client";

/**
 * 旁支小窗 Side Chat（第 1 切片）：针对单个需求/报价细节单独深聊，不弄乱主对话流。
 * 与主线共享同一管家昵称、家庭摘要与当前草稿上下文（底层同一 /api/concierge/chat）。
 * 支持多话题新建/切换/删除，以及把最后结论一键带回主线。
 */
import { useEffect, useRef, useState } from "react";
import { CornerUpLeft, Plus, Send, Trash2, X } from "lucide-react";
import type { GuidedField, TalkDraft } from "@/base/order/publish-draft";
import type { ConciergeMessage, SideTopic } from "@/lib/concierge/types";
import { streamConciergeChat } from "@/lib/concierge/stream-client";

const TRANSITION = "all 300ms cubic-bezier(0.16, 1, 0.3, 1)" as const;

function newId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export interface SideChatDrawerProps {
  butlerName: string;
  topics: SideTopic[];
  activeTopicId: string | null;
  currentDraft: TalkDraft;
  guidedFields: GuidedField[];
  householdSummary: Record<string, string> | null;
  onClose: () => void;
  onCreateTopic: (title?: string) => string;
  onSelectTopic: (topicId: string) => void;
  onDeleteTopic: (topicId: string) => void;
  onAppendMessages: (topicId: string, updater: (msgs: ConciergeMessage[]) => ConciergeMessage[]) => void;
  onBringBack: (topicId: string) => void;
  /** 第 2 切片：旁支消息上云回调（线程已有云端 id 时以本地 id 幂等追加）。 */
  onSyncMessage?: (topicId: string, message: ConciergeMessage) => void;
}

export default function SideChatDrawer({
  butlerName,
  topics,
  activeTopicId,
  currentDraft,
  guidedFields,
  householdSummary,
  onClose,
  onCreateTopic,
  onSelectTopic,
  onDeleteTopic,
  onAppendMessages,
  onBringBack,
  onSyncMessage,
}: SideChatDrawerProps) {
  const [input, setInput] = useState("");
  const abortRef = useRef<AbortController | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const activeTopic = topics.find((t) => t.id === activeTopicId) ?? null;
  const messages = activeTopic?.messages ?? [];

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length, activeTopicId]);

  useEffect(() => () => abortRef.current?.abort(), []);

  const send = async (rawText: string) => {
    const text = rawText.trim();
    if (!text) return;
    setInput("");
    let topicId = activeTopicId;
    if (!topicId) topicId = onCreateTopic(text.slice(0, 12));
    const historyMsgs = (topics.find((t) => t.id === topicId)?.messages ?? messages).slice(-8);
    // eslint-disable-next-line react-hooks/purity -- 发送手势内生成消息时间戳，不参与 render 输出
    const userMsg: ConciergeMessage = { id: newId("side-user"), role: "user", content: text, ts: Date.now() };
    onAppendMessages(topicId, (msgs) => [...msgs, userMsg]);
    onSyncMessage?.(topicId, userMsg);

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    let assistantId: string | null = null;
    let assistantTs = 0;
    let finalContent = "";
    const ensureAssistant = () => {
      if (!assistantId) {
        assistantId = newId("side-ai");
        const id = assistantId;
        assistantTs = Date.now();
        onAppendMessages(topicId as string, (msgs) => [...msgs, { id, role: "assistant", content: "", ts: assistantTs }]);
      }
      return assistantId;
    };
    const result = await streamConciergeChat(
      {
        message: text,
        history: historyMsgs.map((m) => ({ role: m.role === "assistant" ? "assistant" : "user", content: m.content })),
        currentDraft,
        guidedFields,
        butlerName,
        householdSummary,
      },
      {
        onDelta: (delta) => {
          finalContent += delta;
          const id = ensureAssistant();
          onAppendMessages(topicId as string, (msgs) =>
            msgs.map((m) => (m.id === id ? { ...m, content: m.content + delta } : m)),
          );
        },
      },
      controller.signal,
    );
    if (!result.ok && !result.aborted) {
      const id = ensureAssistant();
      onAppendMessages(topicId as string, (msgs) =>
        msgs.map((m) => (m.id === id && !m.content ? { ...m, content: result.error || "这条没回上，请再说一次。" } : m)),
      );
      return;
    }
    if (result.ok && assistantId && finalContent) {
      onSyncMessage?.(topicId, { id: assistantId, role: "assistant", content: finalContent, ts: assistantTs });
    }
  };

  const lastAssistantText = [...messages].reverse().find((m) => m.role === "assistant" && m.content.trim())?.content;

  return (
    <div className="fixed inset-0 z-50" role="dialog" aria-modal="true" aria-label="旁支小窗深聊">
      <button type="button" aria-label="关闭旁支小窗" onClick={onClose} className="absolute inset-0 h-full w-full bg-black/30" />
      <aside
        data-testid="concierge-side-drawer"
        className="absolute right-0 top-0 flex h-full w-full max-w-md flex-col bg-white shadow-xl"
        style={{ borderRadius: "24px 0 0 24px", transition: TRANSITION }}
      >
        <header className="flex items-center gap-2 border-b border-[var(--color-duo-swan)] px-4 py-3">
          <div className="min-w-0 flex-1">
            <p className="truncate text-base font-black text-[var(--color-duo-eel)]">旁支小窗</p>
            <p className="truncate text-xs text-[var(--color-duo-wolf)]">和{butlerName}单独深聊，不弄乱主线</p>
          </div>
          <button
            type="button"
            data-testid="concierge-side-bring-back"
            disabled={!activeTopic || !lastAssistantText}
            onClick={() => activeTopic && onBringBack(activeTopic.id)}
            className="inline-flex min-h-[44px] items-center gap-1 rounded-full bg-[var(--color-duo-blue-mist)] px-3 text-sm font-bold text-[var(--color-duo-blue-ink)] disabled:opacity-40"
            style={{ transition: TRANSITION }}
          >
            <CornerUpLeft className="size-4" aria-hidden="true" />
            带回主线
          </button>
          <button
            type="button"
            aria-label="关闭"
            onClick={onClose}
            className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full border border-[var(--color-duo-swan)] bg-white text-[var(--color-duo-eel)]"
          >
            <X className="size-5" aria-hidden="true" />
          </button>
        </header>

        <div className="flex items-center gap-2 overflow-x-auto border-b border-[var(--color-duo-swan)] px-3 py-2">
          {topics.length === 0 && <span className="text-xs text-[var(--color-duo-hare)]">暂无旁支话题</span>}
          {topics.map((topic) => (
            <button
              key={topic.id}
              type="button"
              data-testid="concierge-side-topic-chip"
              aria-pressed={topic.id === activeTopicId}
              onClick={() => onSelectTopic(topic.id)}
              className={`min-h-[36px] max-w-[160px] shrink-0 truncate rounded-full px-3 text-sm font-bold ${
                topic.id === activeTopicId
                  ? "bg-[var(--color-duo-green)] text-[var(--color-duo-eel)]"
                  : "border border-[var(--color-duo-swan)] bg-white text-[var(--color-duo-wolf)]"
              }`}
              style={{ transition: TRANSITION }}
            >
              {topic.title}
            </button>
          ))}
          <button
            type="button"
            data-testid="concierge-side-topic-new"
            onClick={() => onCreateTopic("新话题")}
            className="inline-flex min-h-[36px] shrink-0 items-center gap-1 rounded-full border border-dashed border-[var(--color-duo-hare)] bg-white px-3 text-sm font-bold text-[var(--color-duo-blue-ink)]"
            style={{ transition: TRANSITION }}
          >
            <Plus className="size-4" aria-hidden="true" />
            新建话题
          </button>
          {activeTopic && (
            <button
              type="button"
              data-testid="concierge-side-topic-delete"
              aria-label={`删除话题${activeTopic.title}`}
              onClick={() => onDeleteTopic(activeTopic.id)}
              className="inline-flex min-h-[36px] min-w-[36px] shrink-0 items-center justify-center rounded-full border border-[var(--color-duo-swan)] bg-white text-[var(--color-duo-wolf)]"
            >
              <Trash2 className="size-4" aria-hidden="true" />
            </button>
          )}
        </div>

        <div ref={scrollRef} data-testid="concierge-side-messages" className="min-h-0 flex-1 space-y-3 overflow-y-auto bg-[var(--color-duo-polar)] px-3 py-3">
          {messages.length === 0 && (
            <p className="rounded-2xl bg-white px-4 py-3 text-sm text-[var(--color-duo-wolf)]">
              这个小窗只聊当前这一件事。问完后点「带回主线」，结论会回到主对话里。
            </p>
          )}
          {messages.map((msg) =>
            msg.role === "user" ? (
              <div key={msg.id} className="flex justify-end">
                <p className="max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-lg bg-[var(--color-duo-green-light)] px-3 py-2 text-base text-[var(--color-duo-eel)]">
                  {msg.content}
                </p>
              </div>
            ) : (
              <div key={msg.id} className="flex justify-start">
                <p className="max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-bl-lg bg-white px-3 py-2 text-base text-[var(--color-duo-eel)] shadow-sm">
                  {msg.content || "正在整理回复"}
                </p>
              </div>
            ),
          )}
        </div>

        <form
          className="flex items-end gap-2 border-t border-[var(--color-duo-swan)] px-3 py-3"
          onSubmit={(e) => {
            e.preventDefault();
            void send(input);
          }}
        >
          <label htmlFor="concierge-side-input" className="sr-only">
            旁支小窗输入
          </label>
          <textarea
            id="concierge-side-input"
            data-testid="concierge-side-input"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void send(input);
              }
            }}
            rows={2}
            placeholder={`问问${butlerName}这个细节`}
            className="min-h-[44px] flex-1 resize-none rounded-2xl border border-[var(--color-duo-swan)] bg-white px-3 py-2 text-base text-[var(--color-duo-eel)] outline-none focus:border-[var(--color-duo-blue)]"
          />
          <button
            type="submit"
            data-testid="concierge-side-send"
            disabled={!input.trim()}
            aria-label="发送旁支消息"
            className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-2xl bg-[var(--color-duo-green)] text-[var(--color-duo-eel)] disabled:opacity-40"
            style={{ transition: TRANSITION }}
          >
            <Send className="size-5" aria-hidden="true" />
          </button>
        </form>
      </aside>
    </div>
  );
}
