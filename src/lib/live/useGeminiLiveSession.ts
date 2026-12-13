"use client";

/**
 * Gemini Live 实时双向会话 Hook（7A Layer-1）。
 * - 连接：向 /api/live/token 取一次性令牌（真实 Key 永不下发），以令牌建 ai.live.connect；
 * - 采集：AudioWorklet（public/worklets/pcm-processor.js）16kHz PCM16 流 → sendRealtimeInput；
 * - 播放：24kHz PCM 帧经 LiveAudioQueue 按时长无缝排程；
 * - Barge-in：serverContent.interrupted 或本地 interrupt() 立刻清空播放队列「闭嘴倾听」；
 * - 工具桥：toolCall 经纯核白名单校验后分发回调（STATE_DELTA 体感），并以 SILENT 调度回响应——
 *   后台改契约不打断说话流；未知/非法调用静默回错误响应；
 * - 韧性：GoAway 预告后于关闭时自动重连（新令牌 + 当前草案快照上下文注入）；
 *   长时间无交互自动挂断防烧额度（idleTimeoutMs，≤0 关闭）。
 * 水合铁律：AudioContext/MediaDevices 只在 connect()（用户手势后）内部创建，绝不进首帧渲染。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { GoogleGenAI, Modality } from "@google/genai";
import type { LiveConnectConfig, LiveServerMessage } from "@google/genai";
import {
  LIVE_TOOL_DECLARATIONS,
  buildLiveToolResponse,
  buildReconnectContextMessage,
  sanitizeLiveToolCall,
  type CameraSuggest,
  type GuidedWidgetPush,
  type LiveDraftSnapshotLike,
  type NegotiatePatchDelta,
  type PatchContractDraftDelta,
} from "@/base/live/tools";
import { LiveAudioQueue, createWebAudioPlaybackBackend } from "./audio-queue";
import { pcm16Base64ToFloat32 } from "./pcm";

export type LiveSessionState =
  | "idle"
  | "connecting"
  | "connected"
  | "listening"
  | "speaking"
  | "closed"
  | "error";

export interface GeminiLiveSessionHandlers {
  onPatch?: (patch: PatchContractDraftDelta) => void;
  onWidgets?: (widgets: GuidedWidgetPush[]) => void;
  onCameraSuggest?: (suggestion: CameraSuggest) => void;
  /** 7B 微调模式：口述意见解析增量（回填微调表单）。 */
  onNegotiate?: (patch: NegotiatePatchDelta) => void;
  /** 一轮生成结束（输出转写收尾冲刷用）。 */
  onTurnComplete?: () => void;
  onInputTranscript?: (text: string, final: boolean) => void;
  onOutputTranscript?: (text: string) => void;
  onError?: (message: string) => void;
  onIdleTimeout?: () => void;
}

export interface GeminiLiveSessionOptions extends GeminiLiveSessionHandlers {
  mode?: "demander" | "provider" | "negotiate";
  /** 重连/首连时取当前权威草案概要（由界面持有，Hook 不自持业务状态）。 */
  getDraftSnapshot?: () => LiveDraftSnapshotLike | undefined;
  /** 无任何往来自动挂断毫秒数（默认 180s；≤0 不启用）。 */
  idleTimeoutMs?: number;
  /** GoAway/意外关闭后自动重连（默认 true）。 */
  autoReconnect?: boolean;
}

export interface GeminiLiveSession {
  state: LiveSessionState;
  muted: boolean;
  connect: () => Promise<void>;
  disconnect: () => void;
  /** 本地 Barge-in：立刻停止全部排队播报。 */
  interrupt: () => void;
  setMuted: (muted: boolean) => void;
  /** 7B 按需相机接入：单帧低频图像（base64，不含 data: 前缀亦可）。 */
  sendImageFrame: (dataBase64: string, mimeType?: string) => void;
  sendText: (text: string) => void;
}

interface LiveSessionLike {
  sendRealtimeInput: (params: {
    audio?: { data: string; mimeType: string };
    media?: { data: string; mimeType: string };
  }) => void;
  sendToolResponse: (params: { functionResponses: unknown[] }) => void;
  sendClientContent: (params: {
    turns: Array<{ role: string; parts: Array<{ text: string }> }>;
    turnComplete: boolean;
  }) => void;
  close: () => void;
}

function audioCtxCtor(): typeof AudioContext {
  const w = window as unknown as {
    AudioContext?: typeof AudioContext;
    webkitAudioContext?: typeof AudioContext;
  };
  const Ctor = w.AudioContext ?? w.webkitAudioContext;
  if (!Ctor) throw new Error("当前浏览器不支持 Web Audio，无法开启实时语音");
  return Ctor;
}

export function useGeminiLiveSession(options: GeminiLiveSessionOptions): GeminiLiveSession {
  const [state, setState] = useState<LiveSessionState>("idle");
  const [muted, setMutedState] = useState(false);

  const optionsRef = useRef(options);
  useEffect(() => {
    optionsRef.current = options;
  });

  const sessionRef = useRef<LiveSessionLike | null>(null);
  const queueRef = useRef<LiveAudioQueue | null>(null);
  const outCtxRef = useRef<AudioContext | null>(null);
  const inCtxRef = useRef<AudioContext | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const workletRef = useRef<AudioWorkletNode | null>(null);
  const mutedRef = useRef(false);
  const manualCloseRef = useRef(false);
  const reconnectOnCloseRef = useRef(false);
  const isReconnectRef = useRef(false);
  const openedRef = useRef(false);
  const connectingRef = useRef(false);
  const idleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stateRef = useRef<LiveSessionState>("idle");

  const setStatus = useCallback((s: LiveSessionState) => {
    stateRef.current = s;
    setState(s);
  }, []);

  const touchActivity = useCallback(() => {
    if (idleTimerRef.current) clearTimeout(idleTimerRef.current);
    const ms = optionsRef.current.idleTimeoutMs ?? 180_000;
    if (ms <= 0) return;
    idleTimerRef.current = setTimeout(() => {
      optionsRef.current.onIdleTimeout?.();
      optionsRef.current.onError?.("长时间没有语音往来，已自动挂断以保护额度");
      manualCloseRef.current = true;
      try {
        sessionRef.current?.close();
      } catch {
        /* ignore */
      }
      sessionRef.current = null;
      openedRef.current = false;
      setStatus("closed");
    }, ms);
  }, [setStatus]);

  const ensureQueue = useCallback((): LiveAudioQueue => {
    if (!queueRef.current) {
      const Ctor = audioCtxCtor();
      const ctx = outCtxRef.current ?? new Ctor({ sampleRate: 24000 });
      outCtxRef.current = ctx;
      queueRef.current = new LiveAudioQueue(createWebAudioPlaybackBackend(ctx));
    }
    return queueRef.current;
  }, []);

  const cleanupCapture = useCallback(() => {
    try {
      workletRef.current?.disconnect();
    } catch {
      /* ignore */
    }
    workletRef.current = null;
    try {
      streamRef.current?.getTracks().forEach((t) => t.stop());
    } catch {
      /* ignore */
    }
    streamRef.current = null;
    const inCtx = inCtxRef.current;
    inCtxRef.current = null;
    if (inCtx) void inCtx.close().catch(() => {});
  }, []);

  const startCapture = useCallback(async () => {
    if (typeof window === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      optionsRef.current.onError?.("当前浏览器不支持麦克风输入");
      return;
    }
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    streamRef.current = stream;
    stream.getTracks().forEach((t) => {
      t.enabled = !mutedRef.current;
    });
    const Ctor = audioCtxCtor();
    const ctx = inCtxRef.current ?? new Ctor();
    inCtxRef.current = ctx;
    await ctx.audioWorklet.addModule("/worklets/pcm-processor.js");
    const src = ctx.createMediaStreamSource(stream);
    const node = new AudioWorkletNode(ctx, "pcm-16k");
    node.port.onmessage = (e: MessageEvent) => {
      const data = (e.data as { data?: string } | null)?.data;
      if (!data || mutedRef.current) return;
      const sess = sessionRef.current;
      if (!sess) return;
      sess.sendRealtimeInput({ audio: { data, mimeType: "audio/pcm;rate=16000" } });
      touchActivity();
    };
    const silence = ctx.createGain();
    silence.gain.value = 0;
    src.connect(node);
    node.connect(silence);
    silence.connect(ctx.destination);
    workletRef.current = node;
    if (stateRef.current === "connected") setStatus("listening");
  }, [setStatus, touchActivity]);

  const flushReconnectContext = useCallback(() => {
    isReconnectRef.current = false;
    const text = buildReconnectContextMessage(optionsRef.current.getDraftSnapshot?.());
    if (text && sessionRef.current) {
      sessionRef.current.sendClientContent({
        turns: [{ role: "user", parts: [{ text }] }],
        turnComplete: false,
      });
    }
  }, []);

  const handleMessage = useCallback(
    (msg: LiveServerMessage) => {
      touchActivity();
      const handlers = optionsRef.current;
      if (msg.setupComplete) {
        openedRef.current = true;
        setStatus("connected");
        void startCapture().catch((err) =>
          handlers.onError?.(err instanceof Error ? err.message : "麦克风启动失败"),
        );
        if (isReconnectRef.current) flushReconnectContext();
        return;
      }

      const sc = msg.serverContent;
      if (sc?.interrupted) {
        queueRef.current?.interrupt();
        if (stateRef.current === "speaking") setStatus("listening");
      }
      const interim = sc?.interimInputTranscription?.text;
      if (interim) handlers.onInputTranscript?.(interim, false);
      const inText = sc?.inputTranscription?.text;
      if (inText) handlers.onInputTranscript?.(inText, true);
      const outText = sc?.outputTranscription?.text;
      if (outText) handlers.onOutputTranscript?.(outText);

      for (const part of sc?.modelTurn?.parts ?? []) {
        const data = part.inlineData?.data;
        if (data) {
          ensureQueue().enqueue(pcm16Base64ToFloat32(data));
          if (stateRef.current !== "speaking") setStatus("speaking");
        }
      }
      if (sc?.turnComplete) {
        handlers.onTurnComplete?.();
        if (stateRef.current === "speaking") setStatus("listening");
      }

      for (const fc of msg.toolCall?.functionCalls ?? []) {
        const delta = sanitizeLiveToolCall(fc.name, fc.args);
        if (delta?.kind === "patch") handlers.onPatch?.(delta.patch);
        else if (delta?.kind === "widgets") handlers.onWidgets?.(delta.widgets);
        else if (delta?.kind === "camera") handlers.onCameraSuggest?.(delta.suggestion);
        else if (delta?.kind === "negotiate") handlers.onNegotiate?.(delta.patch);
        const resp = buildLiveToolResponse(
          fc.id,
          fc.name ?? "",
          delta ? { ok: true } : { ok: false, error: "unsupported-or-invalid-call" },
        );
        try {
          sessionRef.current?.sendToolResponse({ functionResponses: [resp] });
        } catch {
          /* 会话已关则忽略 */
        }
      }

      if (msg.goAway && (optionsRef.current.autoReconnect ?? true)) {
        reconnectOnCloseRef.current = true;
      }
    },
    [ensureQueue, flushReconnectContext, setStatus, startCapture, touchActivity],
  );

  // 自引用重连走 ref 间接层（connectCore 的 onclose 回调在运行时经 ref 取当前核心，避免 TDZ/编译器 lint）。
  const connectRef = useRef<((reconnect: boolean) => Promise<void>) | null>(null);

  const connectCore = useCallback(async (reconnect: boolean) => {
    if (connectingRef.current) return;
    if (sessionRef.current && openedRef.current) return;
    connectingRef.current = true;
    manualCloseRef.current = false;
    isReconnectRef.current = reconnect;
    setStatus("connecting");
    try {
      const opts = optionsRef.current;
      const res = await fetch("/api/live/token", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          mode: opts.mode ?? "demander",
          draftSnapshot: opts.getDraftSnapshot?.(),
          // 模块8 受控重连续接标志：服务端据此免扣每日配额（上限防滥用）
          reconnect,
        }),
      });
      const j = (await res.json().catch(() => ({}))) as {
        token?: string;
        model?: string;
        apiVersion?: string;
        message?: string;
        error?: string;
      };
      if (!res.ok || !j.token || !j.model) {
        throw new Error(j.message || j.error || "实时会话令牌获取失败");
      }
      const ai = new GoogleGenAI({
        apiKey: j.token,
        httpOptions: { apiVersion: j.apiVersion ?? "v1alpha" },
      });
      const config: LiveConnectConfig = {
        responseModalities: [Modality.AUDIO],
        inputAudioTranscription: {},
        outputAudioTranscription: {},
        tools: LIVE_TOOL_DECLARATIONS as unknown as LiveConnectConfig["tools"],
      };
      const session = await ai.live.connect({
        model: j.model,
        config,
        callbacks: {
          onopen: () => {
            // setupComplete 在 onmessage 中处理（采集启动与重连上下文须等配置就绪）
          },
          onmessage: handleMessage,
          onerror: (e) => {
            optionsRef.current.onError?.(e?.error?.message ?? "实时会话出错");
          },
          onclose: () => {
            openedRef.current = false;
            sessionRef.current = null;
            cleanupCapture();
            if (manualCloseRef.current) {
              setStatus("idle");
              return;
            }
            if (reconnectOnCloseRef.current && (optionsRef.current.autoReconnect ?? true)) {
              reconnectOnCloseRef.current = false;
              setStatus("connecting");
              void connectRef.current?.(true).catch(() => {
                setStatus("error");
              });
              return;
            }
            setStatus("closed");
          },
        },
      });
      sessionRef.current = session as unknown as LiveSessionLike;
      touchActivity();
    } catch (err) {
      setStatus("error");
      optionsRef.current.onError?.(err instanceof Error ? err.message : "实时会话连接失败");
      throw err;
    } finally {
      connectingRef.current = false;
    }
  }, [cleanupCapture, handleMessage, setStatus, touchActivity]);

  useEffect(() => {
    connectRef.current = connectCore;
  }, [connectCore]);

  const connect = useCallback(() => connectCore(false), [connectCore]);

  const disconnect = useCallback(() => {
    manualCloseRef.current = true;
    reconnectOnCloseRef.current = false;
    if (idleTimerRef.current) clearTimeout(idleTimerRef.current);
    try {
      sessionRef.current?.close();
    } catch {
      /* ignore */
    }
    sessionRef.current = null;
    openedRef.current = false;
    cleanupCapture();
    queueRef.current?.interrupt();
    setStatus("idle");
  }, [cleanupCapture, setStatus]);

  const interrupt = useCallback(() => {
    queueRef.current?.interrupt();
    if (stateRef.current === "speaking") setStatus("listening");
  }, [setStatus]);

  const setMuted = useCallback((m: boolean) => {
    mutedRef.current = m;
    setMutedState(m);
    streamRef.current?.getTracks().forEach((t) => {
      t.enabled = !m;
    });
  }, []);

  const sendImageFrame = useCallback((dataBase64: string, mimeType = "image/jpeg") => {
    const data = dataBase64.includes(",") ? dataBase64.slice(dataBase64.indexOf(",") + 1) : dataBase64;
    sessionRef.current?.sendRealtimeInput({ media: { data, mimeType } });
    touchActivity();
  }, [touchActivity]);

  const sendText = useCallback(
    (text: string) => {
      const t = text.trim();
      if (!t) return;
      sessionRef.current?.sendClientContent({
        turns: [{ role: "user", parts: [{ text: t }] }],
        turnComplete: true,
      });
      touchActivity();
    },
    [touchActivity],
  );

  useEffect(() => {
    return () => {
      manualCloseRef.current = true;
      if (idleTimerRef.current) clearTimeout(idleTimerRef.current);
      try {
        sessionRef.current?.close();
      } catch {
        /* ignore */
      }
      sessionRef.current = null;
      cleanupCapture();
      queueRef.current?.interrupt();
    };
  }, [cleanupCapture]);

  return {
    state,
    muted,
    connect,
    disconnect,
    interrupt,
    setMuted,
    sendImageFrame,
    sendText,
  };
}
