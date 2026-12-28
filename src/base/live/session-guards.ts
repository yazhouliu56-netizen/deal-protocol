/**
 * Live 会话时长/静音守卫纯函数（宪法 #10 降级）：
 * - 单次会话实际连续通话硬上限 600s（GoAway 重连累计不归零，clock 由 Hook 持有）；
 * - 真静音判定：PCM 帧振幅 RMS 阈值——开麦空帧不再续命 idle 计时；
 * - 麦克风拒权/不支持：统一转成通俗中文引导（禁透传英文原始异常），指回常驻文字输入。
 * 纯函数 0 I/O，可单测；阈值/文案集中于此，Hook 只做接线。
 */

export const LIVE_SESSION_HARD_CAP_MS = 600_000;
export const LIVE_SESSION_WARN_BEFORE_MS = 30_000;
/** 人声振幅 RMS 下限：静音底噪通常 <0.005，正常说话多 >0.02。 */
export const VOICE_RMS_THRESHOLD = 0.012;

export function pcmFloatRms(samples: ArrayLike<number>): number {
  const n = samples.length;
  if (!n) return 0;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const v = Number(samples[i]);
    if (Number.isFinite(v)) sum += v * v;
  }
  return Math.sqrt(sum / n);
}

export function isAudibleSamples(samples: ArrayLike<number>, threshold: number = VOICE_RMS_THRESHOLD): boolean {
  return pcmFloatRms(samples) >= threshold;
}

export function isHardCapReached(startedAtMs: number, nowMs: number, capMs: number = LIVE_SESSION_HARD_CAP_MS): boolean {
  if (!Number.isFinite(startedAtMs) || startedAtMs <= 0) return false;
  return nowMs - startedAtMs >= capMs;
}

/** 距硬上限剩余 <= 提示窗且尚未到期时应提示（临近 30 秒温和提醒）。 */
export function shouldWarnHardCap(
  startedAtMs: number,
  nowMs: number,
  warnBeforeMs: number = LIVE_SESSION_WARN_BEFORE_MS,
  capMs: number = LIVE_SESSION_HARD_CAP_MS,
): boolean {
  if (!Number.isFinite(startedAtMs) || startedAtMs <= 0) return false;
  const remaining = capMs - (nowMs - startedAtMs);
  return remaining > 0 && remaining <= warnBeforeMs;
}

export interface MicErrorShape {
  name?: string;
  message?: string;
}

function shapeOf(err: unknown): { name: string; message: string } {
  if (err instanceof Error) return { name: err.name ?? "", message: err.message ?? "" };
  if (err && typeof err === "object") {
    const o = err as Record<string, unknown>;
    return {
      name: typeof o.name === "string" ? o.name : "",
      message: typeof o.message === "string" ? o.message : String(err),
    };
  }
  return { name: "", message: typeof err === "string" ? err : "" };
}

const TEXT_FALLBACK_GUIDE = "直接在下方文字框输入你需要帮忙的事，我照样能帮你完成，不用语音也可以。";

/** 麦克风访问失败 → 通俗中文引导（拒权/无设备/被占用/不支持分流，含微信内置浏览器提示）。 */
export function classifyMicAccessError(err: unknown, opts?: { isWeChat?: boolean }): string {
  const { name, message } = shapeOf(err);
  const hay = `${name} ${message}`.toLowerCase();
  if (/unsupported|not supported|mediadevices|getusermedia|不支持/.test(hay)) {
    return `这个浏览器不支持语音输入，${TEXT_FALLBACK_GUIDE}`;
  }
  if (/notfounderror|devicesnotfound|no device|not found|找不到|未找到.*(设备|麦克风)|没有.*麦克风/.test(hay)) {
    return `没有找到可用的麦克风，请插好耳机或检查系统声音设置后重试。${TEXT_FALLBACK_GUIDE}`;
  }
  if (/notreadable|aborterror|track|被占用|占用|正在使用/.test(hay)) {
    return `麦克风暂时被其他程序占用了，请先关掉其他录音或通话软件再重试。${TEXT_FALLBACK_GUIDE}`;
  }
  if (
    /notallowed|permission|securityerror|denied|拒绝|未授权|不允许/.test(hay)
  ) {
    const wechat = opts?.isWeChat
      ? "你是在微信里打开的页面，微信可能不允许网页使用麦克风，请复制链接到系统浏览器再试语音；"
      : "";
    return `麦克风权限被拒绝了：请点浏览器地址栏左侧的锁形图标，把「麦克风」改成允许。${wechat}${TEXT_FALLBACK_GUIDE}`;
  }
  return `语音启动失败了，请检查麦克风权限后重试。${TEXT_FALLBACK_GUIDE}`;
}

export function isMicAccessErrorMessage(message: string): boolean {
  return /麦克风|语音输入|语音启动|语音通话/.test(message) && /文字框|文字输入/.test(message);
}
