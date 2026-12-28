"use client";

/**
 * 统一语音对话 Hook（5A）：耳朵 + 嘴的双保险门面（5B 对话壳直接消费）。
 * - 识别：桌面 Chrome 优先浏览器原生 Web Speech（实时 interim 出字、连续输入）；
 *   无原生能力时回落 MediaRecorder 录音 → 服务端 /api/asr（Gemini 音频 → 智谱文件 双通道）。
 * - 播报：优先浏览器原生 speechSynthesis（即时、可打断），无能力时走服务端 TTS 链；
 *   stopSpeaking 同步取消原生播报，支持右上角【语音播报 开/关】一键切换。
 * 能力探测只在挂载后 effect 内进行（不进首帧渲染，避免水合分叉）。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { transcribeViaApi } from "./asrClient";
import { speak as speakViaTtsApi, speakWithBrowser } from "./ttsClient";
import { stopSpeaking as stopBrowserSpeaking } from "@/lib/speak";
import { pickRecorderCodec } from "@/lib/voice/recorder-codec";
import { SpeechQueue } from "@/lib/voice/tts-queue";

interface LiveReco {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  maxAlternatives: number;
  start(): void;
  stop(): void;
  abort(): void;
  onresult: ((e: { resultIndex?: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal?: boolean }> }) => void) | null;
  onerror: ((e: { error?: string }) => void) | null;
  onend: (() => void) | null;
}

export interface VoiceConversationHandlers {
  onText: (text: string) => void;
  onInterim?: (text: string) => void;
  onError?: (message: string) => void;
}

export interface VoiceConversation {
  /** 浏览器原生识别可用（Chrome 系）。 */
  webSpeechSupported: boolean;
  /** 原生播报可用。 */
  browserTtsSupported: boolean;
  listening: boolean;
  speaking: boolean;
  /** 实时麦克风音量 0~1（录音路径由 AnalyserNode 驱动；原生识别路径恒 0）。 */
  level: number;
  startListening: (handlers: VoiceConversationHandlers) => Promise<void>;
  stopListening: () => void;
  /** 丢弃本轮录音（按住说话上滑取消）：不转写、不回调 onText。 */
  cancelListening: () => void;
  speakText: (text: string) => Promise<void>;
  stopSpeaking: () => void;
}

function getLiveRecoCtor(): (new () => LiveReco) | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    webkitSpeechRecognition?: new () => LiveReco;
    SpeechRecognition?: new () => LiveReco;
  };
  return w.webkitSpeechRecognition ?? w.SpeechRecognition ?? null;
}

export function useVoiceConversation(): VoiceConversation {
  const [webSpeechSupported, setWebSpeechSupported] = useState(false);
  const [browserTtsSupported, setBrowserTtsSupported] = useState(false);
  const [listening, setListening] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [level, setLevel] = useState(0);
  const recoRef = useRef<LiveReco | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const discardRef = useRef(false);
  const levelRafRef = useRef<number | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const handlersRef = useRef<VoiceConversationHandlers | null>(null);
  const queueRef = useRef<SpeechQueue | null>(null);

  const getQueue = useCallback((): SpeechQueue => {
    if (!queueRef.current) {
      queueRef.current = new SpeechQueue({
        speak: async (text) => {
          const hasBrowserTts = typeof window !== "undefined" && "speechSynthesis" in window;
          if (hasBrowserTts) {
            await speakWithBrowser(text);
          } else {
            await speakViaTtsApi(text);
          }
        },
        cancel: () => stopBrowserSpeaking(),
      });
    }
    return queueRef.current;
  }, []);

  const stopLevelMeter = useCallback(() => {
    if (levelRafRef.current != null) cancelAnimationFrame(levelRafRef.current);
    levelRafRef.current = null;
    try {
      void audioCtxRef.current?.close();
    } catch {
      /* ignore */
    }
    audioCtxRef.current = null;
    setLevel(0);
  }, []);

  const startLevelMeter = useCallback(
    (stream: MediaStream) => {
      try {
        const Ctor = window.AudioContext ??
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!Ctor) return;
        const ctx = new Ctor();
        audioCtxRef.current = ctx;
        void ctx.resume().catch(() => {});
        const source = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        source.connect(analyser);
        const buf = new Uint8Array(analyser.fftSize);
        const tick = () => {
          analyser.getByteTimeDomainData(buf);
          let sum = 0;
          for (let i = 0; i < buf.length; i++) {
            const v = (buf[i] - 128) / 128;
            sum += v * v;
          }
          const rms = Math.sqrt(sum / buf.length);
          setLevel(Math.min(1, rms * 3));
          levelRafRef.current = requestAnimationFrame(tick);
        };
        tick();
      } catch {
        /* 音量反馈不可用时静默降级（功能不受影响） */
      }
    },
    [],
  );

  useEffect(() => {
    const raf = requestAnimationFrame(() => {
      setWebSpeechSupported(getLiveRecoCtor() !== null);
      setBrowserTtsSupported(
        typeof window !== "undefined" && "speechSynthesis" in window,
      );
    });
    return () => {
      cancelAnimationFrame(raf);
      try { recoRef.current?.abort(); } catch { /* ignore */ }
      try { recorderRef.current?.stop(); } catch { /* ignore */ }
      streamRef.current?.getTracks().forEach((t) => t.stop());
      stopLevelMeter();
      queueRef.current?.stop();
      stopBrowserSpeaking();
    };
  }, [stopLevelMeter]);

  const stopListening = useCallback(() => {
    setListening(false);
    const reco = recoRef.current;
    if (reco) {
      recoRef.current = null;
      try { reco.stop(); } catch { /* ignore */ }
      return;
    }
    const mr = recorderRef.current;
    if (mr && mr.state !== "inactive") {
      recorderRef.current = null;
      try { mr.stop(); } catch { /* ignore */ }
    }
  }, []);

  const cancelListening = useCallback(() => {
    discardRef.current = true;
    setListening(false);
    stopLevelMeter();
    const reco = recoRef.current;
    if (reco) {
      recoRef.current = null;
      try { reco.abort(); } catch { /* ignore */ }
      return;
    }
    const mr = recorderRef.current;
    if (mr && mr.state !== "inactive") {
      recorderRef.current = null;
      try { mr.stop(); } catch { /* ignore */ }
    }
  }, [stopLevelMeter]);

  const startListening = useCallback(async (handlers: VoiceConversationHandlers) => {
    discardRef.current = false;
    handlersRef.current = handlers;
    const Ctor = getLiveRecoCtor();
    if (Ctor) {
      // 原生实时识别：interim 出字 + final 定稿（连续输入由调用方在一轮结束后续启）。
      const reco = new Ctor();
      reco.lang = "zh-CN";
      reco.interimResults = true;
      reco.continuous = false;
      reco.maxAlternatives = 1;
      reco.onresult = (e) => {
        let interim = "";
        let finalText = "";
        const start = e.resultIndex ?? 0;
        for (let i = start; i < e.results.length; i++) {
          const r = e.results[i] as ArrayLike<{ transcript: string }> & { isFinal?: boolean };
          const t = r?.[0]?.transcript?.trim() ?? "";
          if (r?.isFinal) finalText += t;
          else interim += t;
        }
        if (discardRef.current) return;
        if (interim) handlersRef.current?.onInterim?.(interim);
        if (finalText) {
          handlersRef.current?.onText(finalText);
          setListening(false);
        }
      };
      reco.onerror = (e) => {
        setListening(false);
        recoRef.current = null;
        handlersRef.current?.onError?.(e.error ?? "语音识别失败");
      };
      reco.onend = () => {
        recoRef.current = null;
        setListening(false);
      };
      recoRef.current = reco;
      setListening(true);
      try {
        reco.start();
      } catch (err) {
        setListening(false);
        recoRef.current = null;
        handlersRef.current?.onError?.(err instanceof Error ? err.message : "语音识别启动失败");
      }
      return;
    }

    // 无原生识别：录音兜底（MediaRecorder → 服务端转写）。
    if (typeof window === "undefined" || !navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      handlers.onError?.("当前浏览器不支持语音输入，请改用文字输入");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      chunksRef.current = [];
      // 格式协商（第 4 刀）：iOS mp4 优先，构造不支持时回落浏览器默认 mimeType。
      const codec = pickRecorderCodec();
      let mr: MediaRecorder;
      try {
        mr = new MediaRecorder(stream, { mimeType: codec.mimeType });
      } catch {
        mr = new MediaRecorder(stream);
      }
      mr.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunksRef.current.push(ev.data);
      };
      mr.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
        stopLevelMeter();
        const discarded = discardRef.current;
        const blob = new Blob(chunksRef.current, { type: mr.mimeType || codec.mimeType });
        chunksRef.current = [];
        if (discarded || blob.size === 0) return;
        void transcribeViaApi(blob)
          .then((text) => handlersRef.current?.onText(text))
          .catch(() => {
            handlersRef.current?.onError?.("语音转文字失败，请重试或改用文字输入");
          });
      };
      recorderRef.current = mr;
      mr.start();
      setListening(true);
      startLevelMeter(stream);
    } catch {
      handlers.onError?.("麦克风授权失败，请检查浏览器权限");
    }
  }, [startLevelMeter, stopLevelMeter]);

  const stopSpeaking = useCallback(() => {
    queueRef.current?.stop();
    stopBrowserSpeaking();
    setSpeaking(false);
  }, []);

  const speakText = useCallback(
    async (text: string) => {
      const t = text.trim();
      if (!t) return;
      // 豆包风队列：新播报打断旧播报，文本在队列内清洗（剥 Markdown/PROTOCOL_JSON 机器块）。
      // 浏览器端播报通道存在即走原生（成败都不打服务端 TTS——8B 走查实测揪出逐条 503 之弊）。
      setSpeaking(true);
      try {
        getQueue().interrupt(t);
        await getQueue().whenIdle();
      } catch {
        /* 播报失败不阻断业务（宪法 #10 降级） */
      } finally {
        setSpeaking(false);
      }
    },
    [getQueue],
  );

  return {
    webSpeechSupported,
    browserTtsSupported,
    listening,
    speaking,
    level,
    startListening,
    stopListening,
    cancelListening,
    speakText,
    stopSpeaking,
  };
}
