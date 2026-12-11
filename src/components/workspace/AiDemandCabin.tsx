"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  emptyDraft,
  missingOf,
  type DraftField,
  type InterpretResult,
  type SuggestedStage,
  type TalkDraft,
} from "@/base/order/publish-draft";
import { buildDemandBodyFromDraft } from "@/lib/demand/draft-to-demand";
import { readVoiceBroadcastPref } from "@/lib/voice-pref";
import { stopSpeaking } from "@/lib/speak";
import { useVoiceConversation } from "@/adapters/ai/voice/useVoiceConversation";
import { useGeminiLiveSession } from "@/lib/live/useGeminiLiveSession";
import { applyLivePatchToCabinState, toInterpretResult } from "@/lib/live/apply-patch";
import type { GuidedField } from "@/base/order/publish-draft";
import ProtocolPreviewCard from "./ProtocolPreviewCard";
import GuidedWidget from "./GuidedWidget";
import LiveCallDock from "./LiveCallDock";

export interface CabinPublishResult {
  ok: boolean;
  message?: string;
  code?: string;
}

export interface AiDemandCabinProps {
  /** 真实发单执行方（DemanderView 负责 POST /api/demands + 结果回收）。 */
  onPublish: (body: Record<string, unknown>) => Promise<CabinPublishResult>;
  /** 库内既有模板直查（命中免生成）。 */
  knownAmmoIdFor?: (category: string) => string | null | undefined;
  /** 7B：登录态（未登录点实时通话走登录引导）。缺省视为已登录（兼容既有挂载）。 */
  isAuthed?: boolean;
  onRequestLogin?: () => void;
}

interface ChatMsg {
  role: "user" | "assistant";
  text: string;
}

const EXAMPLES: Array<{ icon: string; label: string; sentence: string }> = [
  { icon: "🚚", label: "同城急件跑腿", sentence: "明天下午帮我跑腿取一份文件送到国贸，文件比较贵重，预算40元" },
  { icon: "🏥", label: "医院陪护看护", sentence: "明天下午陪我妈去协和复查，需要护工陪同，腿脚不便，预算300元" },
  { icon: "🔧", label: "卫生间/厨房装修", sentence: "家里厨房水电改造加刷墙，十平米左右，需要包工包料，预算5000元" },
  { icon: "💆", label: "90分钟上门按摩", sentence: "上门按摩做全身推拿90分钟，女性技师优先，预算150元" },
];

const FIELD_LABELS: Record<DraftField, string> = {
  category: "服务类目",
  time: "期望时间",
  area: "服务地点",
  budget: "预算",
};

const WELCOME = "今天需要找人帮什么忙？直接打字或按住说话，AI 帮你梳理事前保障并拟定专属协议。";

async function downscalePhoto(file: File): Promise<string | null> {
  try {
    const bitmap = await createImageBitmap(file);
    const maxSide = 1024;
    const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.82);
  } catch {
    // 位图不支持时回落原图直读（服务端仍有体积守卫）。
    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : null);
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(file);
    });
  }
}

/**
 * AI 语音对话需求舱（5B）：一句话进 → 多轮引导 → 协议草案实时生长 → 一键真实发单。
 * 语音双通道：原生 Web Speech 实时出字（hook 内优先）/ 录音转写兜底；播报受右上角开关控制。
 */
export default function AiDemandCabin({ onPublish, knownAmmoIdFor, isAuthed = true, onRequestLogin }: AiDemandCabinProps) {
  const voice = useVoiceConversation();
  const [messages, setMessages] = useState<ChatMsg[]>([{ role: "assistant", text: WELCOME }]);
  const [input, setInput] = useState("");
  const [draft, setDraft] = useState<TalkDraft>(() => emptyDraft());
  const [result, setResult] = useState<InterpretResult | null>(null);
  const [stages, setStages] = useState<SuggestedStage[]>([]);
  const [busy, setBusy] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [publishMsg, setPublishMsg] = useState<CabinPublishResult | null>(null);
  const [photos, setPhotos] = useState<string[]>([]);
  const [photoFacts, setPhotoFacts] = useState<string[]>([]);
  const [previewVersion, setPreviewVersion] = useState(0);
  // 7B Live 实时通话状态（微件推送/相机建议/错误行）
  const [liveWidgets, setLiveWidgets] = useState<GuidedField[]>([]);
  const [cameraSuggest, setCameraSuggest] = useState<string | null>(null);
  const [liveError, setLiveError] = useState<string | null>(null);
  const [liveLastLine, setLiveLastLine] = useState<string | null>(null);
  const outputBufferRef = useRef("");
  const draftRef = useRef(draft);
  const resultRef = useRef(result);
  const stagesRef = useRef<SuggestedStage[]>([]);
  const photoFactsRef = useRef<string[]>([]);
  useEffect(() => {
    draftRef.current = draft;
  }, [draft]);
  useEffect(() => {
    resultRef.current = result;
  }, [result]);
  useEffect(() => {
    stagesRef.current = stages;
  }, [stages]);
  useEffect(() => {
    photoFactsRef.current = photoFacts;
  }, [photoFacts]);
  const scrollRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const busyRef = useRef(false);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, busy]);

  const appendMsg = useCallback((role: ChatMsg["role"], text: string) => {
    setMessages((prev) => [...prev.slice(-11), { role, text }]);
  }, []);

  // 7B Gemini Live 实时通话：转写进气泡流、工具增量合并进草案（STATE_DELTA）、微件动态渲染。
  const live = useGeminiLiveSession({
    mode: "demander",
    getDraftSnapshot: () => ({
      category: draftRef.current.category,
      scene: resultRef.current?.domainProfile?.scene,
      focusTags: resultRef.current?.domainProfile?.focusTags,
      time: draftRef.current.time,
      area: draftRef.current.area,
      budgetYuan: draftRef.current.budgetYuan,
      deliveryNotes: draftRef.current.note || undefined,
    }),
    onPatch: (patch) => {
      const next = applyLivePatchToCabinState(
        {
          draft: draftRef.current,
          domainProfile: resultRef.current?.domainProfile ?? null,
          guidedFields: resultRef.current?.guidedFields ?? [],
          stages: stagesRef.current,
          photoFacts: photoFactsRef.current,
          liveProtocolPreview: resultRef.current?.liveProtocolPreview ?? null,
        },
        patch,
      );
      setDraft(next.draft);
      setStages(next.stages);
      setResult(toInterpretResult(next));
      setPreviewVersion((v) => v + 1);
    },
    onWidgets: (widgets) => {
      const mapped: GuidedField[] = widgets.map((w) => ({
        key: w.key,
        question: w.question,
        widget: w.widget,
        options: w.options,
        required: false,
        value: "",
      }));
      setLiveWidgets((prev) => [...prev.filter((p) => !mapped.some((m) => m.key === p.key)), ...mapped].slice(-3));
    },
    onCameraSuggest: (s) => setCameraSuggest(s.reason),
    onInputTranscript: (text, final) => {
      if (final) {
        appendMsg("user", text);
        setInput("");
      } else {
        setInput(text);
      }
    },
    onOutputTranscript: (text) => {
      outputBufferRef.current += text;
      setLiveLastLine(text);
    },
    onTurnComplete: () => {
      const t = outputBufferRef.current.trim();
      if (t) appendMsg("assistant", t);
      outputBufferRef.current = "";
    },
    onError: (m) => setLiveError(m),
    onIdleTimeout: () => {
      appendMsg("assistant", "实时通话已自动挂断（长时间无语音往来），右侧草案已保留，继续打字告诉我即可。");
    },
  });

  const liveActive = live.state !== "idle" && live.state !== "closed";
  const liveConnected = live.state === "connected" || live.state === "listening" || live.state === "speaking";

  const startLiveCall = useCallback(() => {
    if (!isAuthed) {
      onRequestLogin?.();
      return;
    }
    // 防双重语音：进 Live 前先静默旧版浏览器 TTS 与原生播报。
    stopSpeaking();
    voice.stopSpeaking();
    setLiveError(null);
    setCameraSuggest(null);
    void live.connect().catch(() => {});
  }, [isAuthed, live, onRequestLogin, voice]);

  const hangupLive = useCallback(() => {
    live.disconnect();
    setCameraSuggest(null);
    appendMsg("assistant", "通话结束，右侧草案已保留完整——可以继续打字补充，也可以直接确认发布匹配。");
  }, [appendMsg, live]);

  const send = useCallback(
    async (rawText: string, withPhotos?: string[]) => {
      const text = rawText.trim();
      const pics = withPhotos ?? photos;
      if ((!text && pics.length === 0) || busyRef.current) return;
      busyRef.current = true;
      setBusy(true);
      setPublishMsg(null);
      voice.stopSpeaking();
      appendMsg("user", text || "（发送了一张图片）");
      setInput("");
      try {
        const res = await fetch("/api/publish/interpret", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            text,
            history: messages.slice(-6).map((m) => `${m.role === "user" ? "我" : "AI"}：${m.text}`),
            draft,
            photos: pics,
          }),
        });
        const j = (await res.json().catch(() => null)) as InterpretResult | null;
        if (!res.ok || !j?.draft) {
          appendMsg("assistant", "刚才连接有点不稳，我没听清——请再说一遍或直接打字补充。");
          return;
        }
        setDraft(j.draft);
        setResult(j);
        const facts = (j.photoFacts ?? []).filter(Boolean);
        if (facts.length > 0) setPhotoFacts(facts);
        if (j.suggestedStages && j.suggestedStages.length > 0) setStages(j.suggestedStages);
        setPreviewVersion((v) => v + 1);
        if (pics.length > 0) setPhotos([]);
        if (pics.length > 0 && facts.length > 0) {
          appendMsg(
            "assistant",
            `📷 已看清现场：${facts.join("；")}。完工时须提供现场对比照片，这条已写进验收条款。`,
          );
        }
        const preview = j.liveProtocolPreview;
        const assistantText =
          j.question ??
          (j.missing.length > 0
            ? `还差一点信息：${j.missing.map((f) => FIELD_LABELS[f]).join("、")}，右侧草案已同步更新。`
            : `草案已成型${preview ? `：《${preview.title}》` : ""}，你看右侧确认后即可发布匹配。`);
        appendMsg("assistant", assistantText);
        if (readVoiceBroadcastPref()) {
          void voice.speakText(assistantText);
        }
      } catch {
        appendMsg("assistant", "网络好像断了一下，请再试一次。");
      } finally {
        busyRef.current = false;
        setBusy(false);
      }
    },
    [appendMsg, draft, messages, photos, voice],
  );

  const onMicToggle = useCallback(() => {
    if (busyRef.current) return;
    if (voice.listening) {
      voice.stopListening();
      return;
    }
    voice.stopSpeaking();
    void voice.startListening({
      onText: (t) => {
        void send(t);
      },
      onInterim: (t) => setInput(t),
      onError: (m) => appendMsg("assistant", m),
    });
  }, [appendMsg, send, voice]);

  const onPickPhotos = useCallback(async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const picked: string[] = [];
    for (const f of Array.from(files).slice(0, 3)) {
      if (!f.type.startsWith("image/")) continue;
      const url = await downscalePhoto(f);
      if (url) picked.push(url);
    }
    if (picked.length > 0) setPhotos((prev) => [...prev, ...picked].slice(0, 3));
  }, []);

  const missingLabels = missingOf(draft).map((f) => FIELD_LABELS[f]);
  // 解读引导 + Live 推送微件合并展示/发单（微件点选值同步进草案）。
  const displayGuided = useMemo(
    () => [...(result?.guidedFields ?? []), ...liveWidgets],
    [result, liveWidgets],
  );

  const answerLiveWidget = useCallback(
    (field: GuidedField, text: string) => {
      const value = text.includes("：") ? text.slice(text.indexOf("：") + 1) : text;
      setLiveWidgets((prev) => prev.map((w) => (w.key === field.key ? { ...w, value } : w)));
      appendMsg("user", text);
      setDraft((prev) => ({ ...prev, note: [prev.note, text].filter(Boolean).join("；").slice(0, 300) }));
      setPreviewVersion((v) => v + 1);
    },
    [appendMsg],
  );

  const handleConfirmPublish = useCallback(async () => {
    if (publishing) return;
    setPublishing(true);
    setPublishMsg(null);
    try {
      const body = await buildDemandBodyFromDraft(
        draft,
        {
          extras: {
            domainProfile: result?.domainProfile ?? null,
            guidedFields: displayGuided,
            suggestedStages: stages,
            photoFacts,
          },
          ammoId: knownAmmoIdFor?.(draft.category) ?? null,
        },
        {
          findByCategory: async (category) => knownAmmoIdFor?.(category) ?? null,
        },
      );
      const r = await onPublish(body);
      setPublishMsg(r);
      if (r.ok) appendMsg("assistant", r.message ?? "发布成功，系统已开始为你匹配服务方。");
    } catch {
      setPublishMsg({ ok: false, message: "发布失败，请检查网络后重试。" });
    } finally {
      setPublishing(false);
    }
  }, [appendMsg, displayGuided, draft, knownAmmoIdFor, onPublish, photoFacts, publishing, result, stages]);

  return (
    <div className="grid items-start gap-4 lg:grid-cols-[3fr_2fr]">
      {/* 左：对话舱 */}
      <div className="duo-card flex min-h-[480px] min-w-0 flex-col p-4 sm:p-5">
        {/* 6 批 C 位：拍照识物发单（差异化入口，点击直达相册/相机） */}
        <button
          type="button"
          onClick={() => fileRef.current?.click()}
          className="mb-3 flex w-full items-center gap-3 rounded-3xl border border-[var(--color-duo-blue)]/40 bg-gradient-to-r from-[var(--color-duo-blue-mist)] to-white px-4 py-3 text-left shadow-sm transition hover:brightness-105"
          data-testid="photo-publish-entry"
        >
          <span aria-hidden className="text-2xl">📷</span>
          <span className="min-w-0">
            <span className="block text-sm font-bold text-[var(--color-duo-eel)]">拍现场照发单</span>
            <span className="block text-xs leading-5 text-[var(--color-duo-wolf)]">
              拍漏水/维修/家政/搬家现场，AI 自动看图估量，并把完工对比照片写进验收条款
            </span>
          </span>
          <span aria-hidden className="ml-auto shrink-0 text-[var(--color-duo-blue-ink)]">→</span>
        </button>
        <div className="flex flex-wrap gap-2 pb-3" aria-label="情境示例">
          {EXAMPLES.map((ex) => (
            <button
              key={ex.label}
              type="button"
              disabled={busy}
              onClick={() => void send(ex.sentence)}
              className="inline-flex min-h-[44px] items-center gap-1 rounded-full border border-[var(--color-duo-swan)] bg-white px-3.5 py-1.5 text-sm text-[var(--color-duo-eel)] shadow-sm transition hover:border-[var(--color-duo-blue)] hover:bg-[var(--color-duo-blue-mist)] disabled:opacity-50"
            >
              <span aria-hidden>{ex.icon}</span>
              {ex.label}
            </button>
          ))}
        </div>

        <div ref={scrollRef} className="max-h-[380px] flex-1 space-y-3 overflow-y-auto pr-1" data-testid="chat-scroll">
          {messages.map((m, i) => (
            <div
              key={i}
              style={{ animationDelay: `${Math.min(i, 6) * 60}ms` }}
              className={`duo-rise flex ${m.role === "user" ? "justify-end" : "justify-start"}`}
            >
              <div
                className={`max-w-[85%] whitespace-pre-wrap rounded-3xl px-4 py-2.5 text-sm leading-6 ${
                  m.role === "user"
                    ? "rounded-br-md bg-[var(--color-duo-green)] font-medium text-neutral-900"
                    : "rounded-bl-md bg-[var(--color-duo-polar)] text-[var(--color-duo-eel)]"
                }`}
              >
                {m.text}
              </div>
            </div>
          ))}

          {busy && (
            <div className="flex justify-start" aria-live="polite">
              <div className="animate-pulse rounded-3xl rounded-bl-md bg-[var(--color-duo-blue-mist)] px-4 py-2.5 text-sm text-[var(--color-duo-blue-ink)]">
                AI 正在理解你的需求…
              </div>
            </div>
          )}

          {/* 动态引导问题卡（GenUI）：已确认打勾，未确认给快捷芯片 */}
          {result && result.guidedFields && result.guidedFields.length > 0 && (
            <div className="space-y-2 pt-1" data-testid="guided-fields">
              {result.guidedFields.map((f) => (
                <div key={f.key} className="duo-rise rounded-3xl border border-[var(--color-duo-swan)]/70 bg-white px-4 py-3 shadow-sm">
                  <p className="text-sm font-medium text-[var(--color-duo-eel)]">
                    {f.value ? "✓ " : ""}
                    {f.question}
                    {f.required && !f.value ? <span className="ml-1 text-red-500">*</span> : null}
                  </p>
                  <GuidedWidget field={f} disabled={busy} onAnswer={(t) => void send(t)} />
                </div>
              ))}
            </div>
          )}

          {/* 7B Live 推送微件：点选即同步进草案状态 */}
          {liveWidgets.length > 0 && (
            <div className="space-y-2 pt-1" data-testid="live-widgets">
              {liveWidgets.map((f) => (
                <div key={f.key} className="duo-rise rounded-3xl border border-[var(--color-duo-blue)]/40 bg-white px-4 py-3 shadow-sm">
                  <p className="text-sm font-medium text-[var(--color-duo-eel)]">
                    {f.value ? "✓ " : ""}
                    {f.question}
                  </p>
                  <GuidedWidget field={f} disabled={busy} onAnswer={(t) => answerLiveWidget(f, t)} />
                </div>
              ))}
            </div>
          )}
        </div>

        {photos.length > 0 && (
          <p className="pt-2 text-xs text-[var(--color-duo-blue-ink)]">
            已选 {photos.length} 张现场照，点发送后 AI 会看图，并把完工对比照片要求写进验收条款。
          </p>
        )}
        {photos.length > 0 && (
          <div className="flex flex-wrap gap-2 pt-2">
            {photos.map((p, i) => (
              <span key={i} className="relative inline-block">
                {/* eslint-disable-next-line @next/next/no-img-element -- 本地预览 dataURL，无需 next/image */}
                <img src={p} alt={`待发送图片${i + 1}`} className="h-14 w-14 rounded-xl object-cover" />
                <button
                  type="button"
                  aria-label="移除图片"
                  onClick={() => setPhotos((prev) => prev.filter((_, x) => x !== i))}
                  className="absolute -right-1.5 -top-1.5 flex h-6 w-6 items-center justify-center rounded-full bg-[var(--color-duo-eel)] text-xs text-white"
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        )}

        {/* 7B 实时通话状态条（仅通话进行中渲染；草案状态通话结束后完整保留） */}
        {liveActive && (
          <LiveCallDock
            state={live.state}
            muted={live.muted}
            liveConnected={liveConnected}
            onToggleMute={() => live.setMuted(!live.muted)}
            onInterrupt={() => live.interrupt()}
            onHangup={hangupLive}
            onSendFrame={(dataUrl) => live.sendImageFrame(dataUrl)}
            cameraSuggestReason={cameraSuggest}
            lastLine={liveLastLine}
            error={liveError}
          />
        )}

        {/* ChatGPT 式底部输入胶囊 */}
        <div className="flex items-center gap-1.5 rounded-full border border-[var(--color-duo-swan)] bg-white p-1.5 shadow-[0_6px_24px_-8px_rgba(15,23,42,0.18)]">
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            multiple
            hidden
            onChange={(e) => {
              void onPickPhotos(e.target.files);
              e.target.value = "";
            }}
          />
          {!liveActive && (
            <button
              type="button"
              onClick={startLiveCall}
              aria-label="实时通话"
              title="实时通话：像打电话一样跟 AI 聊需求"
              className="inline-flex min-h-[44px] shrink-0 items-center gap-1 rounded-full bg-[var(--color-duo-green)] px-3 text-sm font-bold text-neutral-900 shadow-sm transition hover:brightness-105"
            >
              📞<span className="hidden sm:inline">通话</span>
            </button>
          )}
          <button
            type="button"
            aria-label="拍照或传图补充需求"
            title="拍现场照发单"
            onClick={() => fileRef.current?.click()}
            className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full text-lg hover:bg-[var(--color-duo-polar)]"
          >
            📷
          </button>
          <input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) void send(input);
            }}
            placeholder={voice.listening ? "正在听你说话…" : "说说你需要什么帮忙…"}
            aria-label="需求输入"
            className="min-w-0 flex-1 bg-transparent px-2 text-base text-[var(--color-duo-eel)] outline-none placeholder:text-[var(--color-duo-hare)]"
          />
          <button
            type="button"
            onClick={onMicToggle}
            disabled={busy}
            aria-pressed={voice.listening}
            className={`inline-flex min-h-[44px] shrink-0 items-center gap-1 rounded-full px-3.5 text-sm font-medium transition disabled:opacity-50 ${
              voice.listening
                ? "voice-listening bg-[var(--color-duo-green)] text-neutral-900"
                : "bg-[var(--color-duo-blue-mist)] text-[var(--color-duo-blue-ink)] hover:brightness-105"
            }`}
          >
            🎙️ {voice.listening ? "正在听…点我结束" : "语音说"}
          </button>
          <button
            type="button"
            aria-label="发送"
            disabled={busy || (!input.trim() && photos.length === 0)}
            onClick={() => void send(input)}
            className="flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-full bg-[var(--color-duo-green)] text-lg font-bold text-neutral-900 shadow-sm transition hover:brightness-105 disabled:opacity-40"
          >
            ↑
          </button>
        </div>
      </div>

      {/* 右：协议草案实时生长预览 */}
      <div key={previewVersion} className={`min-w-0 ${previewVersion > 0 ? "duo-grow" : ""}`}>
        <ProtocolPreviewCard
          draft={draft}
          domainProfile={result?.domainProfile ?? null}
          guidedFields={displayGuided}
          stages={stages}
          liveProtocolPreview={result?.liveProtocolPreview ?? null}
          photoFacts={photoFacts}
          missingLabels={missingLabels}
          publishing={publishing}
          onStagesChange={setStages}
          onConfirm={() => void handleConfirmPublish()}
        />
      </div>

      {publishMsg && (
        <div
          className={`rounded-3xl px-4 py-3 text-sm lg:col-span-2 ${
            publishMsg.ok
              ? "bg-[var(--color-duo-blue-mist)] text-[var(--color-duo-blue-ink)]"
              : "bg-red-50 text-red-700"
          }`}
          role="status"
        >
          {publishMsg.message}
          {!publishMsg.ok && publishMsg.code === "VERIFICATION_REQUIRED" && (
            <>
              {" "}
              <Link href="/verification" className="font-medium underline">
                去完成实名认证 →
              </Link>
            </>
          )}
        </div>
      )}
    </div>
  );
}
