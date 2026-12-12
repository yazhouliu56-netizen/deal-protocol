"use client";

/**
 * 13B 合同沟通室（ContractChatPanel）：买卖双方文字/图片 + 系统事件时间轴 + 未读红点。
 * 数据：GET /api/contracts/[id]/messages（after 游标增量）+ Realtime INSERT 秒推；
 * 打开/可见状态自动标已读；切后台回来经 useRealtimeSync 基线补拉。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSession } from "@/components/SessionProvider";
import { useVoiceConversation } from "@/adapters/ai/voice/useVoiceConversation";
import { downscalePhotoToDataUrl } from "@/lib/photo";
import { ANTI_BYPASS_NOTICE } from "@/lib/chat/anti-bypass";
import { useRealtimeSync } from "@/lib/realtime/useRealtimeSync";

interface ChatMessageRow {
  id: string;
  sender_id: string | null;
  sender_role: string;
  msg_type: string;
  content: string;
  attachment_meta: { sha256?: string; dataUrl?: string } | null;
  compliance_flag: string | null;
  created_at: string;
}

export default function ContractChatPanel({ contractId }: { contractId: string }) {
  const { user } = useSession();
  const voice = useVoiceConversation();
  const [messages, setMessages] = useState<ChatMessageRow[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [open, setOpen] = useState(true);
  const [input, setInput] = useState("");
  const [photoDataUrl, setPhotoDataUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [notice, setNotice] = useState("");
  const scrollRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const lastTsRef = useRef<string>("");
  const myId = user?.id ?? "";

  const markRead = useCallback(async () => {
    try {
      const res = await fetch(`/api/contracts/${contractId}/messages/read`, { method: "POST" });
      if (res.ok) setUnreadCount(0);
    } catch {
      /* 已读标记失败不打扰主流程 */
    }
  }, [contractId]);

  const mergeMessages = useCallback((incoming: ChatMessageRow[]) => {
    if (incoming.length === 0) return;
    setMessages((prev) => {
      const seen = new Set(prev.map((m) => m.id));
      const fresh = incoming.filter((m) => !seen.has(m.id));
      if (fresh.length === 0) return prev;
      const merged = [...prev, ...fresh].sort((a, b) => (a.created_at < b.created_at ? -1 : 1));
      lastTsRef.current = merged[merged.length - 1]?.created_at ?? lastTsRef.current;
      return merged;
    });
  }, []);

  const fetchAfter = useCallback(
    async (after: string) => {
      const qs = after ? `?after=${encodeURIComponent(after)}` : "";
      const res = await fetch(`/api/contracts/${contractId}/messages${qs}`);
      if (!res.ok) return;
      const j = (await res.json()) as { messages: ChatMessageRow[]; unreadCount: number };
      mergeMessages(j.messages ?? []);
      setUnreadCount(j.unreadCount ?? 0);
      if (open && document.visibilityState === "visible" && (j.unreadCount ?? 0) > 0) {
        void markRead();
      }
    },
    [contractId, markRead, mergeMessages, open],
  );

  // 首拉 + 实时订阅 + 切后台补拉（useRealtimeSync 内置 visibility/online/重连基线）。
  useEffect(() => {
    queueMicrotask(() => {
      void fetchAfter("");
    });
  }, [fetchAfter]);

  useRealtimeSync({
    channelName: `contract-chat:${contractId}`,
    subscriptions: [{ table: "contract_messages", filter: `contract_id=eq.${contractId}` }],
    onChange: () => {
      void fetchAfter(lastTsRef.current);
    },
  });

  // 轮询兜底：Realtime 在个别网络/鉴权环境下可能不达时，前台可见状态下周期增量补拉（6s）。
  useEffect(() => {
    const t = setInterval(() => {
      if (document.visibilityState === "visible") void fetchAfter(lastTsRef.current);
    }, 6000);
    return () => clearInterval(t);
  }, [fetchAfter]);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, open]);

  const send = async () => {
    const text = input.trim();
    if (busy || (!text && !photoDataUrl)) return;
    setBusy(true);
    setErr("");
    setNotice("");
    try {
      const res = await fetch(`/api/contracts/${contractId}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: photoDataUrl
          ? JSON.stringify({ msgType: "image", imageDataUrl: photoDataUrl, content: text })
          : JSON.stringify({ msgType: "text", content: text }),
      });
      const j = (await res.json().catch(() => null)) as {
        error?: string;
        message?: ChatMessageRow;
        antiBypass?: { reasons: string[]; notice: string } | null;
      } | null;
      if (!res.ok || !j?.message) {
        setErr(j?.error ?? "发送失败，请重试");
        return;
      }
      mergeMessages([j.message]);
      lastTsRef.current = j.message.created_at;
      if (j.antiBypass) setNotice(j.antiBypass.notice || ANTI_BYPASS_NOTICE);
      setInput("");
      setPhotoDataUrl(null);
    } catch {
      setErr("网络异常，发送失败，请重试");
    } finally {
      setBusy(false);
    }
  };

  const onPickPhoto = async (files: FileList | null) => {
    if (!files?.length) return;
    setErr("");
    try {
      const url = await downscalePhotoToDataUrl(files[0]);
      if (!url) {
        setErr("图片处理失败（格式不受支持或文件损坏），请换一张试试。");
        return;
      }
      setPhotoDataUrl(url);
    } catch {
      setErr("图片读取失败，请换一张试试。");
    }
  };

  const startVoice = () => {
    voice.stopSpeaking();
    void voice.startListening({
      onText: (t) => setInput(t),
      onError: (m) => setErr(m),
    });
  };

  const mine = useCallback((m: ChatMessageRow) => !!myId && m.sender_id === myId, [myId]);
  const visibleMessages = useMemo(() => messages, [messages]);

  return (
    <section className="rounded-3xl border border-[var(--color-duo-swan)] bg-white p-4 shadow-sm" data-testid="contract-chat">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => {
          setOpen((v) => !v);
          if (!open) void markRead();
        }}
        className="flex min-h-[44px] w-full items-center gap-2 text-left"
      >
        <span className="text-base font-bold text-[var(--color-duo-eel)]">💬 双方履约沟通（实时）</span>
        {unreadCount > 0 && (
          <span className="min-w-5 rounded-full bg-red-600 px-1.5 text-center text-[11px] font-bold text-white" data-testid="chat-unread-badge">
            {unreadCount}
          </span>
        )}
        <span className="ml-auto text-xs text-[var(--color-duo-wolf)]">{open ? "收起 ▴" : "展开 ▾"}</span>
      </button>

      {open && (
        <div className="mt-2">
          <div ref={scrollRef} className="max-h-96 space-y-2 overflow-y-auto rounded-2xl bg-[var(--color-duo-polar)] p-3" data-testid="chat-scroll">
            {visibleMessages.length === 0 && (
              <p className="py-6 text-center text-sm text-[var(--color-duo-hare)]">还没有消息，在下方说点什么开始沟通</p>
            )}
            {visibleMessages.map((m) => {
              if (m.msg_type === "system_event") {
                return (
                  <div key={m.id} className="flex justify-center" data-testid="chat-system">
                    <span className="rounded-full bg-white px-3 py-1 text-center text-[11px] leading-5 text-[var(--color-duo-wolf)] shadow-sm">
                      {m.content}
                    </span>
                  </div>
                );
              }
              const isMine = mine(m);
              return (
                <div key={m.id} className={`flex flex-col ${isMine ? "items-end" : "items-start"}`}>
                  <div
                    className={`max-w-[85%] rounded-3xl px-3.5 py-2.5 text-sm leading-6 shadow-sm ${
                      isMine
                        ? "rounded-br-md bg-[var(--color-duo-green)] text-neutral-900"
                        : "rounded-bl-md bg-white text-[var(--color-duo-eel)]"
                    }`}
                    data-testid={isMine ? "chat-msg-mine" : "chat-msg-theirs"}
                  >
                    {m.msg_type === "image" && m.attachment_meta?.dataUrl && (
                      // eslint-disable-next-line @next/next/no-img-element -- 压缩存证 dataUrl，无需 next/image
                      <img src={m.attachment_meta.dataUrl} alt="发送的图片" className="mb-1 max-h-48 w-auto rounded-xl" />
                    )}
                    {m.content && <p className="whitespace-pre-wrap break-words">{m.content}</p>}
                  </div>
                  {m.compliance_flag === "anti_bypass" && (
                    <p className="mt-1 max-w-[85%] rounded-xl bg-amber-50 px-2.5 py-1 text-[11px] leading-4 text-amber-800" data-testid="chat-antibypass-note">
                      {ANTI_BYPASS_NOTICE}
                    </p>
                  )}
                </div>
              );
            })}
          </div>

          {photoDataUrl && (
            <div className="mt-2 flex items-center gap-2" data-testid="chat-photo-preview">
              {/* eslint-disable-next-line @next/next/no-img-element -- 发送前本地预览 */}
              <img src={photoDataUrl} alt="待发送图片预览" className="h-14 w-14 rounded-xl object-cover" />
              <button type="button" className="min-h-[44px] rounded-full px-2 text-xs text-red-600 underline" onClick={() => setPhotoDataUrl(null)}>
                移除图片
              </button>
            </div>
          )}
          {err && (
            <p className="mt-2 rounded-xl bg-red-50 px-3 py-2 text-xs text-red-700" role="alert" data-testid="chat-error">
              {err}
            </p>
          )}
          {notice && (
            <p className="mt-2 rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-800" role="status">
              {notice}
            </p>
          )}

          <div className="mt-3 flex items-center gap-1.5">
            <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={(e) => void onPickPhoto(e.target.files)} />
            <button
              type="button"
              aria-label="发送现场图片"
              disabled={busy}
              onClick={() => fileRef.current?.click()}
              className="flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-full bg-[var(--color-duo-blue-mist)] text-lg disabled:opacity-50"
            >
              📷
            </button>
            <button
              type="button"
              aria-label="语音输入"
              disabled={busy}
              onClick={startVoice}
              className="flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-full bg-[var(--color-duo-blue-mist)] text-lg disabled:opacity-50"
            >
              🎙️
            </button>
            <input
              aria-label="聊天输入"
              data-testid="chat-input"
              value={input}
              disabled={busy}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) void send();
              }}
              placeholder="说点什么…（回车发送）"
              className="min-h-[44px] min-w-0 flex-1 rounded-full border border-[var(--color-duo-swan)] bg-white px-3.5 text-base text-[var(--color-duo-eel)] outline-none focus:border-[var(--color-duo-blue)] disabled:opacity-50"
            />
            <button
              type="button"
              disabled={busy || (!input.trim() && !photoDataUrl)}
              onClick={() => void send()}
              className="inline-flex min-h-[44px] shrink-0 items-center rounded-full bg-[var(--color-duo-green)] px-4 text-sm font-bold text-neutral-900 shadow-sm disabled:opacity-40"
              data-testid="chat-send"
            >
              发送
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
