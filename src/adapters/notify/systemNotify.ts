/**
 * 本地系统通知（Notification API）— 纯本地能力层。
 * diffNotifEvents：纯函数，比较前后两帧数据，产出应弹的系统通知（可单测）。
 * notify / requestNotifyPermission：window 安全，未授权/不支持时静默 no-op。
 */

export interface SystemNotif {
  id: string;
  title: string;
  body: string;
}

export interface NotifDiffInput {
  meId: string;
  waves: {
    id: string;
    authorId: string;
    status: string;
    capacity?: number;
    basics: { category: string };
    /** 拼位裂变：最后一次真实增量时间戳（变化 → “邀请裂变 +1”）。 */
    fissionUpdatedAt?: number;
  }[];
  claims: {
    id: string;
    waveId: string;
    status: string;
    price?: number;
  }[];
  friendRequests: { id: string; toId: string; fromId: string }[];
}

/** 比较 prev → next 两帧，产出新增事件（按 成局/报价/拼位/接单/好友 五类）。 */
export function diffNotifEvents(
  prev: NotifDiffInput,
  next: NotifDiffInput
): SystemNotif[] {
  const out: SystemNotif[] = [];
  const prevWave = new Map(prev.waves.map((w) => [w.id, w]));
  const prevClaim = new Set(prev.claims.map((c) => c.id));
  const prevFriend = new Set(prev.friendRequests.map((f) => f.id));
  const nextWaveById = new Map(next.waves.map((w) => [w.id, w]));

  // 成局：我的多人拼单局（≥2 人）首次进入 assembled（拼满）。
  for (const w of next.waves) {
    if (w.authorId !== next.meId) continue;
    if ((w.capacity ?? 1) < 2) continue;
    const was = prevWave.get(w.id);
    if (w.status === "assembled" && was?.status !== "assembled") {
      out.push({
        id: `assembled:${w.id}`,
        title: `🎉 ${w.basics.category} 拼满成局`,
        body: "人齐了，去「我的」看看队伍并开始履约",
      });
    }
  }

  // 裂变回报（转介绍杠杆）：我的局的 fissionUpdatedAt 前进 → 有人经分享回应。
  for (const w of next.waves) {
    if (w.authorId !== next.meId) continue;
    const was = prevWave.get(w.id);
    const curAt = w.fissionUpdatedAt ?? 0;
    const prevAt = was?.fissionUpdatedAt ?? 0;
    if (!was || !curAt) continue;
    if (curAt > prevAt) {
      out.push({
        id: `fission:${w.id}:${curAt}`,
        title: `🪃 ${w.basics.category} 邀请裂变 +1`,
        body: "有人通过你的分享加入并回应，分享发力了",
      });
    }
  }

  // 报价/拼位/接单：我的局上出现新 claim。
  for (const c of next.claims) {
    if (prevClaim.has(c.id)) continue;
    const w = nextWaveById.get(c.waveId);
    if (!w || w.authorId !== next.meId) continue;
    if (c.status === "offered") {
      out.push({
        id: `offer:${c.id}`,
        title: `📨 ${w.basics.category} 来了新报价`,
        body: c.price ? `¥${c.price} · 去「我的」拍板` : "快去看看报价",
      });
    } else if (c.status === "joined") {
      out.push({
        id: `joined:${c.id}`,
        title: `🪑 ${w.basics.category} 有人拼位占座`,
        body: "拼位进行中，满员自动成局",
      });
    } else if (c.status === "accepted") {
      const isOpen = (w.capacity ?? 1) >= 2;
      out.push(
        isOpen
          ? {
              id: `accepted:${c.id}`,
              title: `🎉 ${w.basics.category} 拼满成局`,
              body: "最后一位已加入，去「我的」开始履约",
            }
          : {
              id: `accepted:${c.id}`,
              title: `✅ ${w.basics.category} 有人正式接单`,
              body: "去「我的」查看进度与履约",
            }
      );
    }
  }

  // 好友申请：发给我的新请求。
  for (const f of next.friendRequests) {
    if (f.toId !== next.meId) continue;
    if (prevFriend.has(f.id)) continue;
    out.push({
      id: `friend:${f.id}`,
      title: "🤝 新的好友申请",
      body: `来自 ${f.fromId}，去「我的」处理`,
    });
  }

  return out;
}

export type NotifyPermission = "granted" | "denied" | "default";

/** 当前系统通知权限（window 安全；不支持时视为 denied）。 */
export function notifyPermission(): NotifyPermission {
  if (typeof window === "undefined" || !("Notification" in window)) {
    return "denied";
  }
  return window.Notification.permission as NotifyPermission;
}

/** 请求系统通知权限（必须由用户手势触发）。 */
export async function requestNotifyPermission(): Promise<NotifyPermission> {
  if (typeof window === "undefined" || !("Notification" in window)) {
    return "denied";
  }
  try {
    const p = await window.Notification.requestPermission();
    return p as NotifyPermission;
  } catch {
    return "denied";
  }
}

/** 模块6 新消息提醒偏好（本地持久化，默认关；仅用户在顶栏主动开启后生效）。 */
const NOTIF_ALERT_PREF_KEY = "oto:notif-alerts";

export function readNotifAlertPref(): boolean {
  try {
    return typeof localStorage !== "undefined" && localStorage.getItem(NOTIF_ALERT_PREF_KEY) === "1";
  } catch {
    return false;
  }
}

export function writeNotifAlertPref(on: boolean): void {
  try {
    localStorage.setItem(NOTIF_ALERT_PREF_KEY, on ? "1" : "0");
  } catch {
    /* 无 localStorage 时静默 */
  }
}

let sharedAudioCtx: AudioContext | null = null;

/** 模块6 WebAudio 轻提示音：双音柔和短促（880→1174Hz，各 0.12s），失败静默。仅在偏好开启时调用。 */
export function playSoftChime(): void {
  try {
    if (typeof window === "undefined") return;
    const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return;
    sharedAudioCtx ??= new Ctor();
    const ctx = sharedAudioCtx;
    if (ctx.state === "suspended") void ctx.resume();
    const now = ctx.currentTime;
    [880, 1174.66].forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.value = freq;
      const at = now + i * 0.14;
      gain.gain.setValueAtTime(0, at);
      gain.gain.linearRampToValueAtTime(0.045, at + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.16);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(at);
      osc.stop(at + 0.18);
    });
  } catch {
    /* 音频不可用静默 */
  }
}

/** 弹系统通知；未授权/不支持时静默 no-op（不抛错）。 */
export function notify(title: string, body: string): boolean {
  if (
    typeof window === "undefined" ||
    !("Notification" in window) ||
    window.Notification.permission !== "granted"
  ) {
    return false;
  }
  try {
    new window.Notification(title, { body, silent: false });
    return true;
  } catch {
    return false;
  }
}