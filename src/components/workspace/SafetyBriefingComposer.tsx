"use client";

/**
 * 第2-1B刀《今日安心简报》录入卡（服务方）：pickRecorderCodec + transcribeViaApi 转写，20 秒自动停录；
 * 文字手填兜底 + 5 隐患多选；POST /briefing 防连点，成功回调刷新展示卡。
 */
import { useEffect, useRef, useState } from "react";
import { Mic, Send, Square } from "lucide-react";
import { pickRecorderCodec } from "@/lib/voice/recorder-codec";
import { transcribeViaApi } from "@/adapters/ai/voice/asrClient";
import { FALL_RISK_OPTIONS, type SafetyBriefingData } from "./SafetyBriefingCard";

const MAX_RECORD_SECONDS = 20;

export default function SafetyBriefingComposer({ contractId, onSubmitted }: {
  contractId: string; onSubmitted?: (briefing: SafetyBriefingData) => void;
}) {
  const [text, setText] = useState("");
  const [risks, setRisks] = useState<string[]>([]);
  const [recording, setRecording] = useState(false);
  const [secondsLeft, setSecondsLeft] = useState(MAX_RECORD_SECONDS);
  const [transcribing, setTranscribing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const streamRef = useRef<MediaStream | null>(null);
  const timerRef = useRef<number | undefined>(undefined);
  const remainingRef = useRef(MAX_RECORD_SECONDS);
  const busyRef = useRef(false);

  const clearTimer = () => {
    if (timerRef.current !== undefined) {
      window.clearInterval(timerRef.current);
      timerRef.current = undefined;
    }
  };

  const stopTracks = () => {
    try {
      streamRef.current?.getTracks().forEach((t) => t.stop());
    } catch {
      /* 停轨失败不阻断 */
    }
    streamRef.current = null;
  };

  const finishRecording = () => {
    clearTimer();
    const rec = recorderRef.current;
    if (!rec) return;
    recorderRef.current = null;
    try {
      rec.stop();
    } catch {
      setRecording(false);
      stopTracks();
    }
  };

  const startRecording = async () => {
    if (recorderRef.current || transcribing) return;
    setError("");
    setNotice("");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      const codec = pickRecorderCodec();
      let rec: MediaRecorder;
      try {
        rec = new MediaRecorder(stream, { mimeType: codec.mimeType });
      } catch {
        rec = new MediaRecorder(stream);
      }
      chunksRef.current = [];
      rec.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) chunksRef.current.push(e.data);
      };
      rec.onstop = () => {
        setRecording(false);
        stopTracks();
        const chunks = chunksRef.current;
        chunksRef.current = [];
        if (chunks.length === 0) return;
        setTranscribing(true);
        const blob = new Blob(chunks, { type: rec.mimeType || codec.mimeType });
        void transcribeViaApi(blob)
          .then((out) => {
            const t = out.trim();
            if (t) setText((prev) => (prev.trim() ? `${prev.trim()} ${t}` : t));
          })
          .catch(() => setNotice("语音转写暂时不可用，可直接在下方文字框手填小结。"))
          .finally(() => setTranscribing(false));
      };
      recorderRef.current = rec;
      rec.start();
      remainingRef.current = MAX_RECORD_SECONDS;
      setSecondsLeft(MAX_RECORD_SECONDS);
      setRecording(true);
      timerRef.current = window.setInterval(() => {
        remainingRef.current -= 1;
        setSecondsLeft(Math.max(0, remainingRef.current));
        if (remainingRef.current <= 0) finishRecording();
      }, 1000);
    } catch {
      setNotice("麦克风未能开启，可直接在下方文字框手填小结。");
    }
  };

  useEffect(() => {
    return () => {
      clearTimer();
      stopTracks();
      recorderRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const toggleRisk = (label: string) => {
    setRisks((prev) => (prev.includes(label) ? prev.filter((r) => r !== label) : [...prev, label]));
  };

  const submit = async () => {
    if (busyRef.current) return;
    const trimmed = text.trim();
    if (trimmed.length < 4) {
      setError("小结至少写4个字，语音转写或手填都可以。");
      return;
    }
    busyRef.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await fetch(`/api/contracts/${contractId}/briefing`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ summaryText: trimmed, fallRisks: risks }),
      });
      const j = (await res.json().catch(() => ({}))) as {
        briefing?: SafetyBriefingData; error?: string; message?: string;
      };
      if (!res.ok || !j.briefing) {
        setError(j.message || j.error || "简报发送失败，请稍后再试。");
        return;
      }
      onSubmitted?.(j.briefing);
      setNotice("今日安心简报已送达家属。");
      setText("");
      setRisks([]);
    } catch {
      setError("网络异常，简报未发送，请重试。");
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  return (
    <section className="rounded-2xl border border-[var(--color-duo-swan)] bg-white p-4" data-testid="safety-briefing-composer">
      <p className="text-sm font-bold text-[var(--color-duo-eel)]">发送《今日安心简报》</p>
      <p className="mt-1 text-xs leading-5 text-[var(--color-duo-wolf)]">
        口述或手写一句今日小结，平台会整理成温暖大白话送给家属；请不要提及联系方式、证件或具体门牌。
      </p>

      <div className="mt-2 flex flex-wrap items-center gap-2">
        {recording ? (
          <>
            <span className="text-sm font-medium text-red-700" data-testid="briefing-countdown">
              正在录音，还剩 {secondsLeft} 秒将自动停录
            </span>
            <button
              type="button"
              onClick={finishRecording}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full border border-red-300 bg-white px-4 py-1.5 text-sm font-bold text-red-700"
              data-testid="briefing-stop-btn"
            >
              <Square className="size-4" aria-hidden="true" /> 停录并转写
            </button>
          </>
        ) : (
          <button
            type="button"
            onClick={() => void startRecording()}
            disabled={transcribing}
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full border border-[var(--color-duo-blue)] bg-[var(--color-duo-blue-mist)] px-4 py-1.5 text-sm font-bold text-[var(--color-duo-blue-ink)] disabled:opacity-50"
            data-testid="briefing-record-btn"
          >
            <Mic className="size-4" aria-hidden="true" /> {transcribing ? "转写中…" : `录制语音小结（最长${MAX_RECORD_SECONDS}秒）`}
          </button>
        )}
      </div>

      <textarea
        aria-label="今日小结"
        data-testid="briefing-summary-input"
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={3}
        maxLength={500}
        placeholder="例如：今天已完成清扫，厨房地面已擦干，老人精神不错。"
        className="mt-2 w-full rounded-2xl border border-[var(--color-duo-swan)] bg-white px-3 py-2 text-base text-[var(--color-duo-eel)] outline-none focus:border-[var(--color-duo-blue)]"
      />

      <p className="mt-3 text-sm font-bold text-[var(--color-duo-eel)]">居家跌倒隐患随手查（可多选）</p>
      <div className="mt-1.5 flex flex-wrap gap-1.5">
        {FALL_RISK_OPTIONS.map((label) => {
          const on = risks.includes(label);
          return (
            <button
              key={label}
              type="button"
              aria-pressed={on}
              onClick={() => toggleRisk(label)}
              className={`inline-flex min-h-[44px] items-center rounded-full px-3.5 py-1.5 text-sm font-medium ${on ? "bg-[var(--color-duo-blue)] text-white" : "border border-[var(--color-duo-swan)] bg-white text-[var(--color-duo-eel)]"}`}
              data-testid={`fall-risk-${label}`}
            >
              {label}
            </button>
          );
        })}
      </div>

      <button
        type="button"
        onClick={() => void submit()}
        disabled={busy || transcribing}
        className="mt-3 inline-flex min-h-[44px] items-center gap-1.5 rounded-full bg-[var(--color-duo-green)] px-4 py-1.5 text-sm font-bold text-neutral-900 disabled:opacity-50"
        data-testid="briefing-submit-btn"
      >
        <Send className="size-4" aria-hidden="true" /> {busy ? "发送中…" : "发送今日安心简报"}
      </button>
      {notice && <p className="mt-2 text-sm text-[var(--color-duo-green-ink)]" role="status">{notice}</p>}
      {error && <p className="mt-2 text-sm text-red-700" role="alert">{error}</p>}
    </section>
  );
}
