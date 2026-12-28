/**
 * 第 2 刀派单多通道强唤醒：站内通知不再静躺——Top3 分波次命中与 RideCheck 节点经
 * Web Push（VAPID，复用 push_subscriptions）+ 离线短信（复用 sos-service 阿里云通道）
 * 自动触发，微信服务号模板消息预留 adapter 占位（未配主体密钥时恒跳过留痕）。
 * 纪律：全部 non-blocking（trigger* fire-and-forget，失败只记结构化日志不阻断主链）；
 * 同接收人同业务短周期冷却防轰炸；未配短信/VAPID 优雅降级（返回 skipped，不抛）。
 * 依赖注入（WakeupDeps）供单测零网络验证；默认发送器在引用时读 env。
 */
import type { SupabaseClient } from "@supabase/supabase-js";

type Svc = SupabaseClient;

/** 短信离线判活：last_seen_at 超过 3 分钟视为离线（缺席按离线，冷却防误轰）。 */
export const SMS_OFFLINE_AFTER_MS = 3 * 60_000;
export const WAKEUP_DEMAND_COOLDOWN_MS = 10 * 60_000;
export const WAKEUP_RIDECHECK_COOLDOWN_MS = 2 * 3600_000;

export function isOfflineForSms(lastSeenAt: string | null | undefined, nowMs: number): boolean {
  if (!lastSeenAt) return true;
  const t = Date.parse(lastSeenAt);
  if (!Number.isFinite(t)) return true;
  return nowMs - t > SMS_OFFLINE_AFTER_MS;
}

/* ---------- 冷却防轰炸（进程内；服务端单实例语义与既有波次计时器同） ---------- */
export interface WakeupCooldown {
  tryAcquire(key: string, nowMs: number): boolean;
}
export function createWakeupCooldown(ttlMs: number): WakeupCooldown & { clear: () => void } {
  const seen = new Map<string, number>();
  return {
    tryAcquire(key, nowMs) {
      const prev = seen.get(key);
      if (prev != null && nowMs - prev < ttlMs) return false;
      seen.set(key, nowMs);
      // 顺带清过期键，防长驻 Map 无界增长
      if (seen.size > 5000) {
        for (const [k, t] of seen) if (nowMs - t >= ttlMs) seen.delete(k);
      }
      return true;
    },
    clear: () => seen.clear(),
  };
}
export const demandWakeupCooldown = createWakeupCooldown(WAKEUP_DEMAND_COOLDOWN_MS);
export const ridecheckWakeupCooldown = createWakeupCooldown(WAKEUP_RIDECHECK_COOLDOWN_MS);

/* ---------- 微信服务号模板消息 adapter（占位，零改动热插拔） ---------- */
export interface WechatTemplateMessage {
  toUserId: string;
  templateId?: string;
  /** 模板字段（thing/phrase 等），由统一结构入参，真实发送时透传公众号 API。 */
  data: Record<string, { value: string }>;
  url?: string;
}
export interface WechatTemplateResult {
  sent: boolean;
  skipped: boolean;
  reason?: string;
}
export interface WechatTemplateAdapter {
  sendTemplate(msg: WechatTemplateMessage): Promise<WechatTemplateResult>;
}
/** 默认占位：无公众号主体/密钥时恒跳过（留痕 reason），不发网络请求。 */
export const wechatTemplateStubAdapter: WechatTemplateAdapter = {
  async sendTemplate() {
    return { sent: false, skipped: true, reason: "WECHAT_TEMPLATE_NOT_CONFIGURED" };
  },
};

/* ---------- 注入面 ---------- */
export interface WakeupPushPayload {
  title: string;
  body: string;
  tag: string;
  url: string;
}
export interface WakeupDeps {
  pushSender?: (svc: Svc, userIds: string[], payload: WakeupPushPayload) => Promise<{ sent: number; failed: number; skipped?: boolean }>;
  smsSender?: (phone: string, text: string) => Promise<boolean>;
  wechatAdapter?: WechatTemplateAdapter;
  now?: () => number;
  cooldown?: WakeupCooldown;
}

function maskPhone(phone: string): string {
  return phone.length >= 7 ? `${phone.slice(0, 3)}****${phone.slice(-2)}` : "***";
}
function logWakeup(event: string, fields: Record<string, unknown>): void {
  try {
    console.warn(JSON.stringify({ event: `dispatch_wakeup_${event}`, ...fields }));
  } catch {
    /* 日志失败不阻断 */
  }
}

async function defaultSmsSender(phone: string, text: string): Promise<boolean> {
  try {
    const { sendSmsBestEffort } = await import("@/modules/m10-sos/sos-service");
    return await sendSmsBestEffort(phone, text);
  } catch {
    return false;
  }
}

/** 默认 VAPID 发送：复用 push_subscriptions + web-push；未配 VAPID → skipped（不抛）。 */
async function defaultPushSender(svc: Svc, userIds: string[], payload: WakeupPushPayload): Promise<{ sent: number; failed: number; skipped?: boolean }> {
  const vapidPub = process.env.VAPID_PUBLIC_KEY;
  const vapidPriv = process.env.VAPID_PRIVATE_KEY;
  if (!vapidPub || !vapidPriv || userIds.length === 0) return { sent: 0, failed: 0, skipped: true };
  try {
    const webpush = (await import("web-push")).default;
    webpush.setVapidDetails(process.env.VAPID_SUBJECT ?? "mailto:admin@oto.app", vapidPub, vapidPriv);
    const { data: subs } = await svc.from("push_subscriptions").select("endpoint, p256dh, auth, user_id").in("user_id", userIds);
    const rows = (subs ?? []) as Array<{ endpoint: string; p256dh: string; auth: string }>;
    if (rows.length === 0) return { sent: 0, failed: 0, skipped: true };
    const body = JSON.stringify({ ...payload, icon: "/icon-192.png", badge: "/icon-192.png" });
    let sent = 0;
    let failed = 0;
    const dead: string[] = [];
    for (const s of rows) {
      try {
        await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, body);
        sent += 1;
      } catch (e) {
        failed += 1;
        const code = (e as { statusCode?: number }).statusCode;
        if (code === 410 || code === 404) dead.push(s.endpoint);
      }
    }
    for (const ep of dead) {
      await svc.from("push_subscriptions").delete().eq("endpoint", ep).then(() => {}, () => {});
    }
    return { sent, failed };
  } catch (e) {
    logWakeup("push_failed", { error: e instanceof Error ? e.message.slice(0, 80) : String(e).slice(0, 80) });
    return { sent: 0, failed: userIds.length };
  }
}

export interface WakeupCandidateInput {
  providerId: string;
  lastSeenAt?: string | null;
  phone?: string | null;
}

export interface DemandWakeupSummary {
  pushed: number;
  smsSent: number;
  skippedCooldown: number;
  skippedNoPush: number;
  wechatSkipped: number;
}

interface ProfileLite { id: string; phone?: string | null; last_seen_at?: string | null }

async function loadProfiles(svc: Svc, userIds: string[]): Promise<Map<string, ProfileLite>> {
  const map = new Map<string, ProfileLite>();
  if (userIds.length === 0) return map;
  try {
    const { data } = await svc.from("profiles").select("id, phone, last_seen_at").in("id", userIds);
    for (const r of (data ?? []) as ProfileLite[]) map.set(r.id, r);
  } catch {
    /* 画像读取失败按离线+无电话降级（Push 仍按订阅发送） */
  }
  return map;
}

/**
 * 派单命中唤醒（Top3/B-Top8/定向/二波共用）：逐人 Push 必发（冷却内跳过）、
 * 离线且有手机号才短信、微信恒走占位 adapter。单人失败隔离不影响其余人。
 */
export async function dispatchDemandWakeup(
  svc: Svc,
  input: {
    demandId: string | null;
    protocolId: string;
    title: string;
    wave: number;
    candidates: WakeupCandidateInput[];
  },
  deps: WakeupDeps = {},
): Promise<DemandWakeupSummary> {
  const now = deps.now?.() ?? Date.now();
  const cooldown = deps.cooldown ?? demandWakeupCooldown;
  const pushSender = deps.pushSender ?? defaultPushSender;
  const smsSender = deps.smsSender ?? defaultSmsSender;
  const wechat = deps.wechatAdapter ?? wechatTemplateStubAdapter;
  const summary: DemandWakeupSummary = { pushed: 0, smsSent: 0, skippedCooldown: 0, skippedNoPush: 0, wechatSkipped: 0 };
  const ids = [...new Set(input.candidates.map((c) => c.providerId).filter(Boolean))];
  if (ids.length === 0) return summary;
  const profiles = await loadProfiles(svc, ids);
  const businessKey = input.demandId ?? input.protocolId;
  const smsText = `【OTO新单提醒】有一单「${String(input.title).slice(0, 30)}」与您匹配，请打开需求大厅查看接单。`;

  const pushTargets: string[] = [];
  const smsJobs: Array<{ providerId: string; phone: string }> = [];
  for (const providerId of ids) {
    const cand = input.candidates.find((c) => c.providerId === providerId);
    const prof = profiles.get(providerId);
    const lastSeen = cand?.lastSeenAt !== undefined ? cand.lastSeenAt : (prof?.last_seen_at ?? null);
    const phone = cand?.phone ?? prof?.phone ?? null;
    if (cooldown.tryAcquire(`demand-push:${providerId}:${businessKey}`, now)) pushTargets.push(providerId);
    else summary.skippedCooldown += 1;
    if (phone && isOfflineForSms(lastSeen, now)) {
      if (cooldown.tryAcquire(`demand-sms:${providerId}:${businessKey}`, now)) smsJobs.push({ providerId, phone });
      else summary.skippedCooldown += 1;
    }
    try {
      const wr = await wechat.sendTemplate({
        toUserId: providerId,
        data: { thing1: { value: String(input.title).slice(0, 20) } },
        url: "/?view=provider",
      });
      if (wr.skipped) summary.wechatSkipped += 1;
    } catch {
      summary.wechatSkipped += 1;
    }
  }

  if (pushTargets.length > 0) {
    try {
      const r = await pushSender(svc, pushTargets, {
        title: `新需求匹配：${String(input.title).slice(0, 30)}`,
        body: "有一单与您匹配，快去需求大厅查看接单。",
        tag: `demand-${businessKey}`,
        url: "/?view=provider",
      });
      summary.pushed += r.sent;
      if (r.skipped) summary.skippedNoPush += pushTargets.length;
    } catch (e) {
      logWakeup("push_failed", { demandId: input.demandId, error: e instanceof Error ? e.message.slice(0, 80) : String(e).slice(0, 80) });
    }
  }
  for (const job of smsJobs) {
    try {
      if (await smsSender(job.phone, smsText)) summary.smsSent += 1;
      else logWakeup("sms_skipped", { providerId: job.providerId, phone: maskPhone(job.phone), reason: "sms-not-configured-or-failed" });
    } catch {
      logWakeup("sms_failed", { providerId: job.providerId, phone: maskPhone(job.phone) });
    }
  }
  return summary;
}

/** fire-and-forget 入口（主链零等待）：任何异常只留痕，绝不冒泡。 */
export function triggerDemandWakeup(
  svc: Svc,
  input: Parameters<typeof dispatchDemandWakeup>[1],
  deps?: WakeupDeps,
): void {
  void dispatchDemandWakeup(svc, input, deps).catch((e) => {
    logWakeup("dispatch_failed", {
      demandId: input.demandId,
      error: e instanceof Error ? e.message.slice(0, 80) : String(e).slice(0, 80),
    });
  });
}

/* ---------- RideCheck 节点唤醒 ---------- */
export interface RidecheckWakeupSummary {
  pushed: number;
  smsSent: number;
  skippedCooldown: number;
  wechatSkipped: number;
}

/** 探询/升级节点：Push 当事人必达（冷却内跳过）、短信有手机号即发（2h 冷却防逐小时轰炸）、微信占位。 */
export async function dispatchRideCheckWakeup(
  svc: Svc,
  input: { contractId: string; level: "probe" | "escalated"; userIds: string[] },
  deps: WakeupDeps = {},
): Promise<RidecheckWakeupSummary> {
  const now = deps.now?.() ?? Date.now();
  const cooldown = deps.cooldown ?? ridecheckWakeupCooldown;
  const pushSender = deps.pushSender ?? defaultPushSender;
  const smsSender = deps.smsSender ?? defaultSmsSender;
  const wechat = deps.wechatAdapter ?? wechatTemplateStubAdapter;
  const summary: RidecheckWakeupSummary = { pushed: 0, smsSent: 0, skippedCooldown: 0, wechatSkipped: 0 };
  const ids = [...new Set(input.userIds.filter(Boolean))];
  if (ids.length === 0) return summary;
  const profiles = await loadProfiles(svc, ids);
  const pushTargets: string[] = [];
  const smsJobs: Array<{ userId: string; phone: string }> = [];
  for (const userId of ids) {
    if (cooldown.tryAcquire(`ridecheck-push:${userId}:${input.contractId}:${input.level}`, now)) pushTargets.push(userId);
    else summary.skippedCooldown += 1;
    const phone = profiles.get(userId)?.phone ?? null;
    if (phone) {
      if (cooldown.tryAcquire(`ridecheck-sms:${userId}:${input.contractId}:${input.level}`, now)) smsJobs.push({ userId, phone });
      else summary.skippedCooldown += 1;
    }
    try {
      const wr = await wechat.sendTemplate({ toUserId: userId, data: { thing1: { value: "安全探询提醒" } }, url: `/workspace/contracts/${input.contractId}` });
      if (wr.skipped) summary.wechatSkipped += 1;
    } catch {
      summary.wechatSkipped += 1;
    }
  }
  if (pushTargets.length > 0) {
    try {
      const r = await pushSender(svc, pushTargets, {
        title: input.level === "escalated" ? "安全探询升级：请立即确认平安" : "安全探询：请确认目前平安",
        body: "检测到本次履约超时且无新的报平安记录，请打开合同页报平安或一键 SOS。",
        tag: `ridecheck-${input.contractId}`,
        url: `/workspace/contracts/${input.contractId}`,
      });
      summary.pushed += r.sent;
    } catch (e) {
      logWakeup("ridecheck_push_failed", { contractId: input.contractId, error: e instanceof Error ? e.message.slice(0, 80) : String(e).slice(0, 80) });
    }
  }
  const smsText = "【OTO安全探询】检测到本次履约已超时未报平安，请打开平台点「报平安」确认平安；如遇险情可一键 SOS。";
  for (const job of smsJobs) {
    try {
      if (await smsSender(job.phone, smsText)) summary.smsSent += 1;
      else logWakeup("ridecheck_sms_skipped", { userId: job.userId, phone: maskPhone(job.phone), reason: "sms-not-configured-or-failed" });
    } catch {
      logWakeup("ridecheck_sms_failed", { userId: job.userId, phone: maskPhone(job.phone) });
    }
  }
  return summary;
}

/** RideCheck 升级短信单发（紧急联系人通道）：同合同同号码 2h 冷却，防逐小时重复轰炸。 */
export async function sendRideCheckSmsOnce(phone: string, contractId: string, text: string, deps: WakeupDeps = {}): Promise<boolean> {
  const now = deps.now?.() ?? Date.now();
  const cooldown = deps.cooldown ?? ridecheckWakeupCooldown;
  if (!cooldown.tryAcquire(`ridecheck-emergency-sms:${maskPhone(phone)}:${contractId}`, now)) return false;
  const smsSender = deps.smsSender ?? defaultSmsSender;
  return smsSender(phone, text);
}
