"use client";

/**
 * 合同沟通室（13B 建，模块6 打磨）：
 * - 数据：GET /api/contracts/[id]/messages（首屏最新 100 正序 / ?after= >= 增量 / ?before= 上翻）
 *   + Realtime INSERT 秒推（useRealtimeSync 结构化绑定）+ 6s 前台轮询兜底；
 * - 打开/可见自动标已读；发送乐观气泡 + 失败重试；图片灯箱；
 * - 智能贴底：仅贴底或本人刚发才滚底，上翻时新消息只浮「↓ N 条新消息」胶囊；
 * - 快捷短语按角色定制；语音追加不覆盖；防逃单提示会话级冷却。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useSession } from "@/components/SessionProvider";
import { useVoiceConversation } from "@/adapters/ai/voice/useVoiceConversation";
import { downscalePhotoToDataUrl } from "@/lib/photo";
import { LightboxShell } from "@/components/shared/ModalShell";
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

interface ChatEntry extends ChatMessageRow {
  pending?: boolean;
  failed?: boolean;
  retryText?: string;
  retryPhoto?: string | null;
}

const QUICK_PHRASES: Record<string, string[]> = {
  provider: ["已出发", "已到楼下请核对位置", "已完成，请验收"],
  customer: ["位置门牌已发请看", "请按约定办理", "收到，马上确认"],
};

const ANTI_BYPASS_COOLDOWN_MS = 60_000;

/** 文本追加（快捷短语/语音共用）：中文直接连，半角词之间补空格。 */
function appendText(prev: string, t: string): string {
  if (!prev) return t;
  if (/\s$/.test(prev)) return prev + t;
  if (/[A-Za-z0-9]$/.test(prev) && /^[A-Za-z0-9]/.test(t)) return prev + " " + t;
  return prev + t;
}

export default function ContractChatPanel({
  contractId,
  myRole,
  locked = false,
  lockReason,
  onUnreadChange,
}: {
  contractId: string;
  myRole?: "customer" | "provider" | null;
  /** 批15 结案锁聊/拉黑锁死：只读存档模式（服务端 403 双保险） */
  locked?: boolean;
  lockReason?: string | null;
  /** 22B 合同页吸顶条未读角标同步（纯展示回调，不改消息逻辑） */
  onUnreadChange?: (count: number) => void;
}) {
  const { user } = useSession();
  const voice = useVoiceConversation();
  const [messages, setMessages] = useState<ChatEntry[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [open, setOpen] = useState(true);
  const [input, setInput] = useState("");
  const [photoDataUrl, setPhotoDataUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [notice, setNotice] = useState("");
  const [unseenNew, setUnseenNew] = useState(0);
  const [hasMoreBefore, setHasMoreBefore] = useState(false);
  const [loadingBefore, setLoadingBefore] = useState(false);
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const lastTsRef = useRef<string>("");
  const myId = user?.id ?? "";
  const openRef = useRef(open);
  const nearBottomRef = useRef(true);
  const lastNoticeAtRef = useRef(0);

  useEffect(() => {
    openRef.current = open;
  }, [open]);

  useEffect(() => {
    onUnreadChange?.(unreadCount);
  }, [unreadCount, onUnreadChange]);

  // 深链 ?chat=open 由默认展开态承接（面板初始 open=true，直达即展开，无需 effect 同步）

  const markRead = useCallback(async () => {
    try {
      const res = await fetch(`/api/contracts/${contractId}/messages/read`, { method: "POST" });
      if (res.ok) setUnreadCount(0);
    } catch {
      /* 已读标记失败不打扰主流程 */
    }
  }, [contractId]);

  const mergeMessages = useCallback(
    (incoming: ChatMessageRow[], opts?: { prepend?: boolean; countUnseen?: boolean }) => {
      if (incoming.length === 0) return;
      setMessages((prev) => {
        const seen = new Set(prev.map((m) => m.id));
        const fresh = incoming.filter((m) => !seen.has(m.id));
        if (fresh.length === 0) return prev;
        const merged = opts?.prepend
          ? [...[...fresh].sort((a, b) => (a.created_at < b.created_at ? -1 : 1)), ...prev]
          : [...prev, ...fresh].sort((a, b) => (a.created_at < b.created_at ? -1 : 1));
        const serverTimes = merged.filter((m) => !m.id.startsWith("tmp-")).map((m) => m.created_at);
        if (serverTimes.length > 0) lastTsRef.current = serverTimes[serverTimes.length - 1];
        return merged;
      });
      // 智能贴底计数：非贴底时入站新消息只进胶囊计数（不拽阅读位置）
      if (opts?.countUnseen !== false && !nearBottomRef.current) {
        const theirs = incoming.filter((m) => m.sender_id !== myId && m.msg_type !== "system_event").length;
        if (theirs > 0) setUnseenNew((n) => n + theirs);
      }
    },
    [myId],
  );

  const fetchAfter = useCallback(
    async (after: string) => {
      const qs = after ? `?after=${encodeURIComponent(after)}` : "";
      const res = await fetch(`/api/contracts/${contractId}/messages${qs}`);
      if (!res.ok) return;
      const j = (await res.json()) as { messages: ChatMessageRow[]; unreadCount: number };
      mergeMessages(j.messages ?? []);
      setUnreadCount(j.unreadCount ?? 0);
      if (!after) setHasMoreBefore((j.messages ?? []).length >= 100);
      if (openRef.current && document.visibilityState === "visible" && (j.unreadCount ?? 0) > 0) {
        void markRead();
      }
    },
    [contractId, markRead, mergeMessages],
  );

  // 首拉（仅合同变化时；面板开合不再触发整屏重拉）
  useEffect(() => {
    queueMicrotask(() => {
      void fetchAfter("");
    });
  }, [fetchAfter]);

  // Realtime 秒推：只订 INSERT（标已读的 UPDATE 不触发多余重载）
  useRealtimeSync({
    channelName: `contract-chat:${contractId}`,
    subscriptions: [{ table: "contract_messages", filter: `contract_id=eq.${contractId}`, event: "INSERT" }],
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

  // 智能贴底：仅当用户本就在底部附近（或本人刚发）才滚底；上翻阅读时绝不拽走。
  useEffect(() => {
    if (!nearBottomRef.current) return;
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, open]);

  const onScrollList = () => {
    const el = scrollRef.current;
    if (!el) return;
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    nearBottomRef.current = near;
    if (near) setUnseenNew(0);
  };

  const jumpToLatest = () => {
    nearBottomRef.current = true;
    setUnseenNew(0);
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  };

  // 向上翻历史：?before= 拉更早一页，载入后保持阅读位置不跳变
  const loadEarlier = async () => {
    const first = messages.find((m) => !m.id.startsWith("tmp-"));
    const el = scrollRef.current;
    if (!first || loadingBefore) return;
    const prevH = el?.scrollHeight ?? 0;
    const prevTop = el?.scrollTop ?? 0;
    nearBottomRef.current = false;
    setLoadingBefore(true);
    try {
      const res = await fetch(
        `/api/contracts/${contractId}/messages?before=${encodeURIComponent(first.created_at)}`,
      );
      if (!res.ok) return;
      const j = (await res.json()) as { messages: ChatMessageRow[] };
      const rows = j.messages ?? [];
      mergeMessages(rows, { prepend: true, countUnseen: false });
      setHasMoreBefore(rows.length >= 100);
      requestAnimationFrame(() => {
        const cur = scrollRef.current;
        if (cur) cur.scrollTop = prevTop + Math.max(0, cur.scrollHeight - prevH);
      });
    } catch {
      /* 加载更早消息失败不打扰主链 */
    } finally {
      setLoadingBefore(false);
    }
  };

  const dispatchSend = async (text: string, photo: string | null, tempId?: string) => {
    setBusy(true);
    setErr("");
    let entryId = tempId;
    if (!entryId) {
      // eslint-disable-next-line react-hooks/purity -- 发送手势内生成临时行 id（毫秒+随机），不参与 render 输出
      entryId = `tmp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const entry: ChatEntry = {
        id: entryId,
        sender_id: myId || null,
        sender_role: myRole ?? "customer",
        msg_type: photo ? "image" : "text",
        content: text,
        attachment_meta: photo ? { dataUrl: photo } : null,
        compliance_flag: null,
        created_at: new Date().toISOString(),
        pending: true,
        retryText: text,
        retryPhoto: photo,
      };
      nearBottomRef.current = true;
      setUnseenNew(0);
      setMessages((prev) => [...prev, entry]);
    } else {
      setMessages((prev) => prev.map((m) => (m.id === entryId ? { ...m, pending: true, failed: false } : m)));
    }
    const markFailed = () =>
      setMessages((prev) => prev.map((m) => (m.id === entryId ? { ...m, pending: false, failed: true } : m)));
    try {
      const res = await fetch(`/api/contracts/${contractId}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: photo
          ? JSON.stringify({ msgType: "image", imageDataUrl: photo, content: text })
          : JSON.stringify({ msgType: "text", content: text }),
      });
      const j = (await res.json().catch(() => null)) as {
        error?: string;
        message?: ChatMessageRow;
        antiBypass?: { reasons: string[]; notice: string } | null;
      } | null;
      if (!res.ok || !j?.message) {
        markFailed();
        return;
      }
      const serverMsg = j.message;
      // 实时回声可能已先把服务端行合入：此时摘除乐观行而非原地替换，防同 id 双行重复 key
      setMessages((prev) => {
        if (prev.some((m) => m.id === serverMsg.id && m.id !== entryId)) {
          return prev.filter((m) => m.id !== entryId);
        }
        return prev.map((m) => (m.id === entryId ? { ...serverMsg } : m));
      });
      if (serverMsg.created_at > lastTsRef.current) lastTsRef.current = serverMsg.created_at;
      // 防逃单提示会话级冷却：60 秒内只优雅展示一次顶部轻提示（气泡角标常驻小字）
      // eslint-disable-next-line react-hooks/purity -- 发送响应回调内取时判定冷却窗，非 render 期调用
      const cooldownNow = Date.now();
      if (j.antiBypass && cooldownNow - lastNoticeAtRef.current > ANTI_BYPASS_COOLDOWN_MS) {
        lastNoticeAtRef.current = cooldownNow;
        setNotice(j.antiBypass.notice || ANTI_BYPASS_NOTICE);
      }
    } catch {
      markFailed();
    } finally {
      setBusy(false);
    }
  };

  const send = () => {
    if (locked) return;
    const text = input.trim();
    if (busy || (!text && !photoDataUrl)) return;
    const t = text;
    const p = photoDataUrl;
    setInput("");
    setPhotoDataUrl(null);
    setNotice("");
    void dispatchSend(t, p);
  };

  const retryEntry = (m: ChatEntry) => {
    if (busy) return;
    void dispatchSend(m.retryText ?? m.content ?? "", m.retryPhoto ?? null, m.id);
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
      // 模块6 语音追加：识别文本接到当前输入末尾，不再覆盖已打的半句话
      onText: (t) => setInput((prev) => appendText(prev, t)),
      onError: (m) => setErr(m),
    });
  };

  const mine = useCallback((m: ChatMessageRow) => !!myId && m.sender_id === myId, [myId]);
  const visibleMessages = messages;
  const resolvedRole =
    myRole ?? visibleMessages.find((m) => mine(m))?.sender_role ?? "customer";
  const quickPhrases = QUICK_PHRASES[resolvedRole === "provider" ? "provider" : "customer"];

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
        <span className="text-base font-bold text-[var(--color-duo-eel)]">双方服务沟通（实时）</span>
        {unreadCount > 0 && (
          <span className="min-w-5 rounded-full bg-red-600 px-1.5 text-center text-[11px] font-bold text-white" data-testid="chat-unread-badge">
            {unreadCount}
          </span>
        )}
        <span className="ml-auto text-xs text-[var(--color-duo-wolf)]">{open ? "收起 ▴" : "展开 ▾"}</span>
      </button>

      {open && (
        <div className="mt-2">
          <div className="relative">
            <div
              ref={scrollRef}
              onScroll={onScrollList}
              className="max-h-96 space-y-2 overflow-y-auto rounded-2xl bg-[var(--color-duo-polar)] p-3"
              data-testid="chat-scroll"
            >
              {visibleMessages.length === 0 && (
                <p className="py-6 text-center text-sm text-[var(--color-duo-hare)]">还没有消息，在下方说点什么开始沟通</p>
              )}
              {hasMoreBefore && visibleMessages.length > 0 && (
                <div className="flex justify-center">
                  <button
                    type="button"
                    data-testid="chat-load-earlier"
                    disabled={loadingBefore}
                    onClick={() => void loadEarlier()}
                    className="inline-flex min-h-[36px] items-center rounded-full bg-white px-3.5 text-xs font-bold text-[var(--color-duo-blue-ink)] shadow-sm disabled:opacity-50"
                  >
                    {loadingBefore ? "加载中…" : "加载更早消息"}
                  </button>
                </div>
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
                        m.failed
                          ? "rounded-br-md border border-red-300 bg-red-50 text-red-800"
                          : isMine
                            ? "rounded-br-md bg-[var(--color-duo-green)] text-neutral-900"
                            : "rounded-bl-md bg-white text-[var(--color-duo-eel)]"
                      } ${m.pending ? "opacity-60" : ""}`}
                      data-testid={isMine ? "chat-msg-mine" : "chat-msg-theirs"}
                    >
                      {m.msg_type === "image" && m.attachment_meta?.dataUrl && (
                        <button
                          type="button"
                          aria-label="查看聊天图片"
                          onClick={() => setLightboxUrl(m.attachment_meta?.dataUrl ?? null)}
                          className="mb-1 block"
                        >
                          {/* eslint-disable-next-line @next/next/no-img-element -- 压缩存证 dataUrl，无需 next/image */}
                          <img src={m.attachment_meta.dataUrl} alt="发送的图片" className="max-h-48 w-auto rounded-2xl" />
                        </button>
                      )}
                      {m.content && <p className="whitespace-pre-wrap break-words">{m.content}</p>}
                    </div>
                    {m.pending && (
                      <span className="mt-0.5 text-[11px] text-[var(--color-duo-wolf)]" data-testid="chat-sending">发送中…</span>
                    )}
                    {m.failed && (
                      <span className="mt-1 flex items-center gap-2 text-[11px] font-bold text-red-600">
                        发送失败
                        <button
                          type="button"
                          data-testid="chat-retry"
                          disabled={busy}
                          onClick={() => retryEntry(m)}
                          className="inline-flex min-h-[32px] items-center rounded-full bg-red-600 px-3 text-white disabled:opacity-50"
                        >
                          重试
                        </button>
                      </span>
                    )}
                    {/* 防逃单小字角标：气泡下 10px 轻提示常驻（全文案保留便于完整阅读），不再整排琥珀横幅刷屏 */}
                    {!m.pending && !m.failed && m.compliance_flag === "anti_bypass" && (
                      <span className="mt-0.5 max-w-[85%] text-[10px] leading-4 text-amber-700" data-testid="chat-antibypass-note">
                        {ANTI_BYPASS_NOTICE}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
            {unseenNew > 0 && (
              <button
                type="button"
                data-testid="chat-new-pill"
                onClick={jumpToLatest}
                className="absolute bottom-3 right-3 inline-flex min-h-[36px] items-center rounded-full bg-[var(--color-duo-eel)] px-3.5 text-xs font-bold text-white shadow-lg"
              >
                ↓ 收到 {unseenNew} 条新消息
              </button>
            )}
          </div>

          {photoDataUrl && (
            <div className="mt-2 flex items-center gap-2" data-testid="chat-photo-preview">
              {/* eslint-disable-next-line @next/next/no-img-element -- 发送前本地预览 */}
              <img src={photoDataUrl} alt="待发送图片预览" className="h-14 w-14 rounded-2xl object-cover" />
              <button type="button" className="min-h-[44px] rounded-full px-2 text-xs text-red-600 underline" onClick={() => setPhotoDataUrl(null)}>
                移除图片
              </button>
            </div>
          )}
          {err && (
            <p className="mt-2 rounded-2xl bg-red-50 px-3 py-2 text-xs text-red-700" role="alert" data-testid="chat-error">
              {err}
            </p>
          )}
          {notice && (
            <p className="mt-2 rounded-2xl bg-amber-50 px-3 py-2 text-xs text-amber-800" role="status">
              {notice}
            </p>
          )}

          {/* 快捷短语：按角色定制，一点填入输入框（可再编辑） */}
          <div className="mt-2.5 flex flex-wrap gap-1.5" aria-label="快捷短语">
            {quickPhrases.map((p) => (
              <button
                key={p}
                type="button"
                data-testid="chat-quick-phrase"
                disabled={busy}
                onClick={() => setInput((prev) => appendText(prev, p))}
                className="inline-flex min-h-[36px] items-center rounded-full border border-[var(--color-duo-swan)] bg-[var(--color-duo-polar)] px-3 text-xs font-bold text-[var(--color-duo-wolf)] hover:bg-white disabled:opacity-50"
              >
                {p}
              </button>
            ))}
          </div>

          {locked && (
            <p className="mt-2 rounded-xl bg-[var(--color-duo-polar)] px-3 py-2 text-xs font-bold text-[var(--color-duo-wolf)]" data-testid="chat-locked-banner" role="status">
              {lockReason ?? "合同已结案，沟通室转为只读存档"}
            </p>
          )}
          <div className="mt-3 flex items-center gap-1.5">
            <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={(e) => void onPickPhoto(e.target.files)} />
            <button
              type="button"
              aria-label="发送现场图片"
              disabled={busy || locked}
              onClick={() => fileRef.current?.click()}
              className="flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-full bg-[var(--color-duo-blue-mist)] text-lg disabled:opacity-50"
            >
              
            </button>
            <button
              type="button"
              aria-label="语音输入"
              disabled={busy || locked}
              onClick={startVoice}
              className="flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-full bg-[var(--color-duo-blue-mist)] text-lg disabled:opacity-50"
            >
              
            </button>
            <input
              aria-label="聊天输入"
              data-testid="chat-input"
              value={input}
              disabled={busy || locked}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) send();
              }}
              placeholder="说点什么…（回车发送）"
              className="min-h-[44px] min-w-0 flex-1 rounded-full border border-[var(--color-duo-swan)] bg-white px-3.5 text-base text-[var(--color-duo-eel)] outline-none focus:border-[var(--color-duo-blue)] disabled:opacity-50"
            />
            <button
              type="button"
              disabled={busy || locked || (!input.trim() && !photoDataUrl)}
              onClick={send}
              className="inline-flex min-h-[44px] shrink-0 items-center rounded-full bg-[var(--color-duo-green)] px-4 text-sm font-bold text-neutral-900 shadow-sm disabled:opacity-40"
              data-testid="chat-send"
            >
              {busy ? "发送中…" : "发送"}
            </button>
          </div>
        </div>
      )}

      {/* 聊天图片灯箱（批14 收编 LightboxShell） */}
      <LightboxShell open={!!lightboxUrl} onClose={() => setLightboxUrl(null)} label="聊天图片大图" testId="chat-lightbox">
        {lightboxUrl && (
          <>
            {/* eslint-disable-next-line @next/next/no-img-element -- 存证 dataUrl */}
            <img src={lightboxUrl} alt="聊天图片大图" className="max-h-[88dvh] max-w-full rounded-2xl object-contain shadow-2xl" />
          </>
        )}
      </LightboxShell>
    </section>
  );
}
