"use client";

/**
 * 强制守护双可见条（ADR-0022）：双方信号态 + 电池上下文 + 报平安入口。
 * 无便捷开关（用户裁决）；失败静默保最后已知态（宪法 #10）。
 */
import { useGuardWatch, type GuardSideState } from "@/hooks/useGuardWatch";
import { useRecording } from "@/hooks/useRecording";
import { useCallback, useEffect, useRef, useState } from "react";
import { startGeoTracker, stopGeoTracker } from "@/adapters/device/geo-tracker";
import { useLongPressSos } from "./useLongPressSos";
import { BatteryLow, CircleCheck, Copy, Lock, Phone, PhoneCall, Scale, Share2, ShieldCheck, ShieldX, Siren, Square, TriangleAlert } from "lucide-react";

// 批15 报警电话按地区可配（110 默认 / 112 / 911）
const EMERGENCY_TEL = process.env.NEXT_PUBLIC_EMERGENCY_TEL || "110";
// 批19A SOS 事后公益热线（地区可配，缺省全国统一号）：心理援助 12356 / 法律援助 12348
const PSYCH_HOTLINE = process.env.NEXT_PUBLIC_PSYCH_HOTLINE || "12356";
const LEGAL_AID_HOTLINE = process.env.NEXT_PUBLIC_LEGAL_AID_HOTLINE || "12348";

/** 第1A刀 老人跌倒/突发不适现场应急提示（守护区与服务方 SOP 卡共用单源，纯大白话文案）。 */
export const ELDER_FALL_SOP_TIP =
  "如遇长辈跌倒或突发不适，严禁私自搀扶搬动以防二次骨折，请第一时间拨打 120 急救并长按求救同步家属";

/** 批19A 公益援助热线入口（工具箱与 SOS 结果区共用；温和直拨，不阻断任何既有动作）。 */
export function SafetyHotlines({ compact = false }: { compact?: boolean }) {
  return (
    <div
      className={compact ? "mt-2 flex flex-wrap gap-1.5" : "mt-3 rounded-xl bg-white p-3"}
      data-testid="safety-hotlines"
    >
      {!compact && (
        <p className="text-xs font-bold text-[var(--color-duo-eel)]">事后公益援助（免费、保密）：</p>
      )}
      <div className={compact ? "flex flex-wrap gap-1.5" : "mt-1.5 flex flex-wrap gap-1.5"}>
        <a
          href={`tel:${PSYCH_HOTLINE}`}
          data-testid="hotline-psych"
          className="inline-flex min-h-[44px] items-center justify-center gap-1 rounded-full bg-[var(--color-duo-blue-mist)] px-3 text-xs font-bold text-[var(--color-duo-blue-ink)] active:scale-[0.98]"
        >
          <Phone className="size-3.5" aria-hidden="true" />
          心理援助 {PSYCH_HOTLINE}
        </a>
        <a
          href={`tel:${LEGAL_AID_HOTLINE}`}
          data-testid="hotline-legal"
          className="inline-flex min-h-[44px] items-center justify-center gap-1 rounded-full bg-[var(--color-duo-blue-mist)] px-3 text-xs font-bold text-[var(--color-duo-blue-ink)] active:scale-[0.98]"
        >
          <Scale className="size-3.5" aria-hidden="true" />
          法律援助 {LEGAL_AID_HOTLINE}
        </a>
      </div>
      {!compact && (
        <p className="mt-1.5 text-[11px] leading-4 text-[var(--color-duo-wolf)]">
          经历险情后若情绪受困扰、或需要维权指引，可拨打官方免费公益热线（心理援助 {PSYCH_HOTLINE} · 法律援助 {LEGAL_AID_HOTLINE}）。
        </p>
      )}
    </div>
  );
}

export interface GuardDescription {
  tone: "standby" | "live" | "warn" | "lost" | "tamper";
  selfLine: string;
  peerLine: string | null;
  batteryLine: string | null;
  showCheckin: boolean;
}

function ageMin(serverNow: number | null, lastSeenMs: number): number {
  if (serverNow == null) return 0;
  return Math.max(0, Math.round((serverNow - lastSeenMs) / 60_000));
}

/** 纯文案映射（可单测；非法输入回 standby，永不抛）。 */
export function describeGuard(
  self: GuardSideState | null,
  peer: GuardSideState | null,
  serverNow: number | null,
  manualMode: boolean,
  batteryLow: boolean,
  batteryLevel: number | null,
): GuardDescription {
  const out: GuardDescription = {
    tone: "standby",
    selfLine: "行程守护待启动 · 出发后自动上报位置",
    peerLine: null,
    batteryLine: null,
    showCheckin: manualMode,
  };
  if (batteryLow) {
    const pct = batteryLevel != null ? `${Math.round(batteryLevel * 100)}%` : "低电量";
    out.batteryLine = `电量低（${pct}）· 请充电保持在线`;
  }
  if (!self) {
    if (manualMode) {
      out.selfLine = "无定位权限 · 用「报平安」手动打卡";
      out.showCheckin = true;
    }
  } else if (self.state === "LIVE") {
    out.tone = "live";
    out.selfLine = "守护中 · 我的信号正常";
  } else if (self.state === "DEGRADED") {
    out.tone = "warn";
    out.selfLine = `我的信号中断 ${ageMin(serverNow, self.lastSeenMs)} 分钟 · 对方已收到提醒`;
    out.showCheckin = true;
  } else if (self.state === "LOST") {
    out.tone = "lost";
    out.selfLine = "我的信号丢失超 15 分钟 · 已升级，请报平安或联系对方";
    out.showCheckin = true;
  } else {
    out.tone = "tamper";
    out.selfLine = "定位已关闭 · 请重新开启以恢复守护";
    out.showCheckin = true;
  }
  if (peer) {
    if (peer.state === "LIVE") out.peerLine = "对方信号正常";
    else if (peer.state === "DEGRADED")
      out.peerLine = `对方信号中断 ${ageMin(serverNow, peer.lastSeenMs)} 分钟 · 已互相提醒`;
    else if (peer.state === "LOST") out.peerLine = "对方信号丢失超 15 分钟 · 已升级";
    else out.peerLine = "对方关闭了定位 · 已标记";
    if (peer.batteryLow && peer.state !== "LIVE") {
      out.peerLine += "（对方电量低，失联可能与没电有关）";
    }
    if (out.tone === "standby") out.tone = "live";
  }
  return out;
}

/** 第2刀静默 SOS 防劫持类：iOS 长按弹窗/选中/滚动全关（touch-none + 私有属性显式声明）。 */
export const SILENT_SOS_BUTTON_CLASS =
  "mt-1.5 inline-flex min-h-[36px] w-full items-center justify-center gap-1 rounded-xl border border-zinc-300 bg-transparent px-2 text-[11px] font-bold opacity-70 active:scale-[0.99] select-none touch-none [-webkit-touch-callout:none] [-webkit-user-select:none]";

const TONE_CLASS: Record<GuardDescription["tone"], string> = {
  standby: "border-zinc-200 bg-zinc-50 text-zinc-500",
  live: "border-[var(--color-duo-green)]/40 bg-[var(--color-duo-green)]/10 text-[var(--color-duo-green-ink)]",
  warn: "border-amber-300 bg-amber-50 text-amber-800",
  lost: "border-red-300 bg-red-50 text-red-700",
  tamper: "border-red-400 bg-red-50 text-red-800",
};

const TONE_ICON: Record<GuardDescription["tone"], typeof ShieldCheck> = {
  standby: ShieldCheck,
  live: ShieldCheck,
  warn: TriangleAlert,
  lost: Siren,
  tamper: ShieldX,
};

export default function GuardStrip({
  demandId,
  contractId,
  onSilentSos,
  compact = false,
}: {
  demandId: string | null;
  /** 批15：行程分享令牌所属合同（未传则仅定位复制可用） */
  contractId?: string | null;
  /** 批15：长按 3 秒隐蔽静默 SOS 回调（父页静默发送，不弹确认窗） */
  onSilentSos?: () => void | Promise<void>;
  /** 22B 合同页安全 Tab 紧凑态：工具箱默认收起，一键展开（其余挂载点保持展开零回归） */
  compact?: boolean;
}) {
  const [toolboxOpen, setToolboxOpen] = useState(!compact);
  const w = useGuardWatch(demandId);
  // 批15 安全工具箱状态
  const [shareUrl, setShareUrl] = useState<string | null>(null);
  const [shareBusy, setShareBusy] = useState(false);
  const [copiedKind, setCopiedKind] = useState<"loc" | "link" | null>(null);
  const [contactsEmpty, setContactsEmpty] = useState(false);
  const [fakeCallOpen, setFakeCallOpen] = useState(false);
  const [fakeAnswered, setFakeAnswered] = useState(false);
  const [silentFired, setSilentFired] = useState(false);
  const ringRef = useRef<{ ctx: AudioContext | null; timer: ReturnType<typeof setInterval> | null }>({ ctx: null, timer: null });

  useEffect(() => {
    let cancelled = false;
    void fetch("/api/profile/emergency-contacts")
      .then((r) => (r.ok ? r.json() : null))
      .then((j: { contacts?: unknown[] } | null) => {
        if (!cancelled && Array.isArray(j?.contacts)) setContactsEmpty(j.contacts.length === 0);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const stopRing = useCallback(() => {
    if (ringRef.current.timer) clearInterval(ringRef.current.timer);
    ringRef.current.timer = null;
    void ringRef.current.ctx?.close().catch(() => {});
    ringRef.current.ctx = null;
  }, []);

  useEffect(() => stopRing, [stopRing]);

  const startRing = useCallback(() => {
    stopRing();
    try {
      const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctx) return;
      const ctx = new Ctx();
      ringRef.current.ctx = ctx;
      const beep = () => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.frequency.value = 1046;
        gain.gain.value = 0.05;
        osc.connect(gain).connect(ctx.destination);
        osc.start();
        osc.stop(ctx.currentTime + 0.18);
      };
      beep();
      ringRef.current.timer = setInterval(beep, 1400);
    } catch {
      /* 无声降级：纯视觉模拟来电 */
    }
  }, [stopRing]);

  const closeFakeCall = useCallback(() => {
    stopRing();
    setFakeCallOpen(false);
    setFakeAnswered(false);
  }, [stopRing]);

  const copyText = useCallback(async (text: string, kind: "loc" | "link") => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand("copy");
      } catch {
        /* 复制失败保留手动路径 */
      }
      ta.remove();
    }
    setCopiedKind(kind);
    setTimeout(() => setCopiedKind(null), 2000);
  }, []);

  const createShare = useCallback(async () => {
    if (!contractId || shareBusy) return;
    setShareBusy(true);
    try {
      const r = await fetch("/api/safety/shares", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ contractId }),
      });
      const j = (await r.json().catch(() => null)) as { url?: string } | null;
      if (r.ok && j?.url) {
        const full = `${window.location.origin}${j.url}`;
        setShareUrl(full);
        void copyText(full, "link");
      }
    } catch {
      /* 生成失败保持按钮态可重试 */
    } finally {
      setShareBusy(false);
    }
  }, [contractId, shareBusy, copyText]);

  const fireSilentSos = useCallback(() => {
    try {
      navigator.vibrate?.(180);
    } catch {
      /* 无震动能力静默继续 */
    }
    void onSilentSos?.();
    setSilentFired(true);
    setTimeout(() => setSilentFired(false), 2500);
  }, [onSilentSos]);
  // 第2刀：指针捕获长按（抖动不中断、真松手才取消），替代旧 leave 即清计时
  const silentSosHandlers = useLongPressSos({ onTrigger: fireSilentSos });
  // 模块5：守护条挂载即开启前台轨迹采样（SOS 快照取尾点），卸载停止（不常驻耗电）
  useEffect(() => {
    if (!demandId) return;
    startGeoTracker(true);
    return () => stopGeoTracker();
  }, [demandId]);
  // B 档自保录音（R-0928-08；A 档自动触发由后端节点流驱动，C 档钩子内拒收）。
  const r = useRecording({ tier: "B", demandId });
  if (!demandId) return null;
  if (w.loading && !w.self && !w.peer) {
    return (
      <section data-testid="guard-strip" data-guard-tone="standby" className="rounded-2xl border px-3 py-2 text-xs font-bold border-zinc-200 bg-zinc-50 text-zinc-400">
        守护加载中…
      </section>
    );
  }
  const d = describeGuard(w.self, w.peer, w.serverNow, w.manualMode, w.batteryLow, w.batteryLevel);
  return (
    <>
    <section
      data-testid="guard-strip"
      data-guard-tone={d.tone}
      className={`rounded-2xl border px-3 py-2 text-xs font-bold ${TONE_CLASS[d.tone]}`}
    >
      <p className="flex items-center gap-1.5">{(() => { const ToneIcon = TONE_ICON[d.tone]; return <ToneIcon className="size-4 shrink-0" aria-hidden="true" />; })()}{d.selfLine}</p>
      {d.peerLine && <p className="mt-1 font-semibold opacity-90">对方 · {d.peerLine}</p>}
      {d.batteryLine && <p className="mt-1 flex items-center gap-1.5 font-semibold opacity-90"><BatteryLow className="size-4 shrink-0" aria-hidden="true" />{d.batteryLine}</p>}
      {d.showCheckin && (
        <button
          type="button"
          data-testid="guard-checkin"
          disabled={w.checkingIn}
          onClick={() => void w.checkin()}
          className="touch-target mt-2 w-full rounded-xl bg-[var(--color-duo-green)] px-3 py-2 text-xs font-extrabold text-neutral-900 disabled:opacity-50"
        >
          {w.checkingIn ? "上报中…" : (<span className="inline-flex items-center gap-1"><CircleCheck className="size-4" aria-hidden="true" />我安全，报平安</span>)}
        </button>
      )}
      <button
        type="button"
        data-testid="guard-record"
        onClick={() => {
          if (r.phase === "recording" || r.phase === "uploading") void r.stop();
          else void r.start();
        }}
        className="touch-target mt-2 w-full rounded-xl border-2 border-[var(--color-duo-red)] px-3 py-2 text-xs font-extrabold text-[var(--color-duo-red)]"
      >
        {r.phase === "recording"
          ? (<span className="inline-flex items-center gap-1"><Square className="size-3.5" aria-hidden="true" />停止上传（{r.seconds}s）</span>)
          : r.phase === "uploading"
            ? "上传中…"
            : r.phase === "sealed"
              ? (<span className="inline-flex items-center gap-1"><Lock className="size-3.5" aria-hidden="true" />已封存 · 再录一段</span>)
              : "一键录音"}
      </button>
      {r.locked && <p className="mt-1 font-semibold opacity-90">录音保护中（完工自动关）</p>}
      {r.error && <p className="mt-1 font-semibold opacity-90">{r.error}</p>}

      {compact && (
        <button
          type="button"
          data-testid="guard-toolbox-toggle"
          aria-expanded={toolboxOpen}
          onClick={() => setToolboxOpen((v) => !v)}
          className="mt-2 inline-flex min-h-[44px] w-full items-center justify-center gap-1 rounded-xl border border-current px-3 text-xs font-extrabold"
        >
          <ShieldCheck className="size-4" aria-hidden="true" />
          安全工具箱 {toolboxOpen ? "收起" : "展开"}
        </button>
      )}
      {toolboxOpen && (
      <>
      {/* 批15 安全工具箱：一键报警 / 复制定位 / 亲友行程分享 / 隐蔽静默 SOS / 模拟来电 */}
      <div className="mt-2 grid grid-cols-2 gap-1.5" data-testid="guard-toolbox">
        <a
          href={`tel:${EMERGENCY_TEL}`}
          data-testid="guard-call-110"
          className="inline-flex min-h-[44px] items-center justify-center gap-1 rounded-xl bg-red-600 px-2 text-xs font-extrabold text-white"
        >
          <Phone className="size-4" aria-hidden="true" />
          一键拨打报警电话 {EMERGENCY_TEL}
        </a>
        <button
          type="button"
          data-testid="guard-copy-location"
          onClick={() => {
            const lat = w.self?.lat;
            const lng = w.self?.lng;
            const text = `【报警定位】当前位置 ${lat != null && lng != null ? `${lat},${lng}` : "暂无定位（请打开定位后重试）"}，时间 ${new Date().toLocaleString("zh-CN", { hour12: false })}，守护编号 ${demandId}${contractId ? `，合同 ${contractId}` : ""}。`;
            void copyText(text, "loc");
          }}
          className="inline-flex min-h-[44px] items-center justify-center gap-1 rounded-xl bg-white px-2 text-xs font-extrabold text-red-700 shadow-sm active:scale-[0.98]"
        >
          <Copy className="size-4" aria-hidden="true" />
          {copiedKind === "loc" ? "定位已复制" : "复制报警定位"}
        </button>
        <button
          type="button"
          data-testid="guard-share-btn"
          disabled={shareBusy || !contractId}
          onClick={() => void createShare()}
          className="inline-flex min-h-[44px] items-center justify-center gap-1 rounded-xl bg-white px-2 text-xs font-extrabold text-[var(--color-duo-blue-ink)] shadow-sm disabled:opacity-50 active:scale-[0.98]"
        >
          <Share2 className="size-4" aria-hidden="true" />
          {shareBusy ? "生成中…" : copiedKind === "link" ? "行程链接已复制" : "分享行程给亲友"}
        </button>
        <button
          type="button"
          data-testid="guard-fake-call-btn"
          onClick={() => {
            setFakeCallOpen(true);
            setFakeAnswered(false);
            startRing();
          }}
          className="inline-flex min-h-[44px] items-center justify-center gap-1 rounded-xl bg-white px-2 text-xs font-extrabold text-[var(--color-duo-blue-ink)] shadow-sm active:scale-[0.98]"
        >
          <PhoneCall className="size-4" aria-hidden="true" />
          模拟家人紧急来电
        </button>
      </div>
      {shareUrl && (
        <p className="mt-1.5 break-all text-[11px] leading-4 opacity-80" data-testid="guard-share-link">{shareUrl}</p>
      )}
      {onSilentSos && (
        <button
          type="button"
          data-testid="guard-silent-sos"
          aria-label="长按3秒隐蔽静默求助"
          {...silentSosHandlers}
          className={SILENT_SOS_BUTTON_CLASS}
        >
          <ShieldCheck className="size-3.5" aria-hidden="true" />
          {silentFired ? "隐蔽求助已发出" : "隐蔽安全盾（长按 3 秒静默求助）"}
        </button>
      )}
      {contactsEmpty && (
        <a
          href="/profile#emergency-contacts"
          data-testid="guard-contacts-setup"
          className="mt-1.5 inline-flex min-h-[36px] w-full items-center justify-center rounded-xl bg-amber-100 px-2 text-[11px] font-bold text-amber-800"
        >
          还未设置紧急联系人 · 点此设置（SOS 将通知亲友）
        </a>
      )}
      </>
      )}
      {/* 第1A刀：老人跌倒应急提示（常驻安全守卫区，长按 SOS 入口不变） */}
      <p className="mt-2 text-[11px] leading-4 font-semibold opacity-90" data-testid="guard-elder-fall-tip">
        {ELDER_FALL_SOP_TIP}
      </p>
      {/* 批19A：事后公益热线（心理援助/法律援助，温和直拨入口） */}
      <SafetyHotlines compact />
    </section>

    {fakeCallOpen && (
      <div className="fixed inset-0 z-[95] flex flex-col items-center justify-between bg-zinc-900/95 px-6 py-14 text-white" data-testid="fake-call-overlay" role="dialog" aria-label="模拟来电">
        <div className="text-center">
          <div className="mx-auto flex size-24 items-center justify-center rounded-full bg-[var(--color-duo-green)] text-neutral-900">
            <Phone className="size-10" aria-hidden="true" />
          </div>
          <p className="mt-4 text-2xl font-black">妈妈</p>
          <p className="mt-1 text-sm text-white/70">{fakeAnswered ? "通话中…" : "手机 · 正在呼入…"}</p>
          {fakeAnswered && (
            <p className="mx-auto mt-4 max-w-xs rounded-2xl bg-white/10 px-4 py-3 text-sm leading-6" data-testid="fake-call-message">
              喂？家里老人突然不舒服，你先回来一趟，路上注意安全。
            </p>
          )}
        </div>
        <div className="flex items-center gap-10">
          <button
            type="button"
            data-testid="fake-call-hangup"
            aria-label="挂断模拟来电"
            onClick={closeFakeCall}
            className="flex size-16 items-center justify-center rounded-full bg-red-500 text-white shadow-lg active:scale-95"
          >
            <Phone className="size-7 rotate-[135deg]" aria-hidden="true" />
          </button>
          {!fakeAnswered && (
            <button
              type="button"
              data-testid="fake-call-answer"
              aria-label="接听模拟来电"
              onClick={() => {
                stopRing();
                setFakeAnswered(true);
              }}
              className="flex size-16 animate-pulse items-center justify-center rounded-full bg-[var(--color-duo-green)] text-neutral-900 shadow-lg active:scale-95"
            >
              <Phone className="size-7" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>
    )}
    </>
  );
}
