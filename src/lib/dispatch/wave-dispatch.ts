/**
 * 分波次派单持久化（全站重整第 5 批抽离自 demands/route.ts）：
 * - wave1 首推落 demand_dispatch_waves 行（候选快照随行），wave2 到期（now+60s）经
 *   CAS wave1_sent -> wave2_sent 单次发送：进程内定时器 / 拒单联动 / cron 巡检三路同 CAS，绝不重推；
 * - wave1 活跃在线不足时合并提前发送 wave2（不傻等 60 秒）；服务重启丢定时器由 cron 到期扫描补推；
 * - 表缺席/落库失败回落旧进程内定时器路径（#10 降级不拦推），行为与旧逻辑等价。
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { triggerDemandWakeup } from "@/lib/notifications/dispatch-wakeup";
import { getFixedProviderIds } from "@/lib/household/service";
import { sortByHouseholdFixed } from "@/lib/household/core";

type Svc = SupabaseClient;

export const WAVE2_DELAY_MS = 60_000;
const TERMINAL_DEMAND_STATUSES = ["COMPLETED", "CANCELLED", "SETTLED", "CLOSED", "ASSIGNED", "IN_PROGRESS"];

export interface WaveCandidateInfo {
  providerId: string;
  distanceM: number;
  skills: string[];
}

export interface DispatchWaveRow {
  id: string;
  demand_id: string;
  protocol_id: string | null;
  title: string;
  is_multi_quote: boolean;
  wave1_ids: string[];
  wave2_ids: string[];
  declined_ids: string[];
  info_by_id: Record<string, { distanceM: number; skills: string[] }>;
  status: "wave1_sent" | "wave2_sent";
  wave2_due_at: string | null;
  updated_at?: string;
}

const WAVE_COLS =
  "id, demand_id, protocol_id, title, is_multi_quote, wave1_ids, wave2_ids, declined_ids, info_by_id, status, wave2_due_at, updated_at";

function asIds(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.length > 0) : [];
}

function asInfoMap(v: unknown): DispatchWaveRow["info_by_id"] {
  if (!v || typeof v !== "object" || Array.isArray(v)) return {};
  const out: DispatchWaveRow["info_by_id"] = {};
  for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
    const o = (val ?? {}) as { distanceM?: unknown; skills?: unknown };
    out[k] = {
      distanceM: typeof o.distanceM === "number" && Number.isFinite(o.distanceM) ? o.distanceM : 0,
      skills: Array.isArray(o.skills) ? (o.skills as string[]) : [],
    };
  }
  return out;
}

function normalizeRow(raw: Record<string, unknown>): DispatchWaveRow {
  return {
    id: String(raw.id ?? ""),
    demand_id: String(raw.demand_id ?? ""),
    protocol_id: typeof raw.protocol_id === "string" ? raw.protocol_id : null,
    title: typeof raw.title === "string" ? raw.title : "",
    is_multi_quote: raw.is_multi_quote === true,
    wave1_ids: asIds(raw.wave1_ids),
    wave2_ids: asIds(raw.wave2_ids),
    declined_ids: asIds(raw.declined_ids),
    info_by_id: asInfoMap(raw.info_by_id),
    status: raw.status === "wave2_sent" ? "wave2_sent" : "wave1_sent",
    wave2_due_at: typeof raw.wave2_due_at === "string" ? raw.wave2_due_at : null,
    updated_at: typeof raw.updated_at === "string" ? raw.updated_at : undefined,
  };
}

export function buildWaveNotificationRows(args: {
  infos: WaveCandidateInfo[];
  title: string;
  protocolId: string;
  demandId: string | null;
  wave: number;
  isMultiQuote: boolean;
}): Array<Record<string, unknown>> {
  const { infos, title, protocolId, demandId, wave, isMultiQuote } = args;
  return infos.map((info) => {
    const km = Math.round((info.distanceM / 1000) * 10) / 10;
    const skillText = (info.skills ?? []).slice(0, 2).join("、");
    const reason = `${wave === 1 && !isMultiQuote ? "优先推荐 · " : ""}距您约 ${km} 公里${skillText ? ` · 专长匹配（${skillText}）` : ""}`;
    return {
      user_id: info.providerId,
      title: `新需求匹配：${title}`,
      content: `有一单「${title}」与您匹配（${reason}），快去需求大厅查看接单。`,
      type: "demand_match",
      link_url: "/?view=provider",
      metadata: {
        category: "order",
        protocolId,
        demandId,
        wave,
        distanceKm: km,
        matchReason: reason,
        quoteMode: isMultiQuote ? "B" : "A",
      },
    };
  });
}

/** 推送一波通知并触发唤醒（与旧 notifyCandidates 同口径：落库失败记指标不冒泡）。 */
export async function notifyWaveCandidates(
  svc: Svc,
  args: {
    infos: WaveCandidateInfo[];
    title: string;
    protocolId: string;
    demandId: string | null;
    wave: number;
    isMultiQuote: boolean;
  },
): Promise<void> {
  if (args.infos.length === 0) return;
  const rows = buildWaveNotificationRows(args);
  const { error: notifyError } = await svc.from("notifications").insert(rows);
  if (notifyError) {
    console.error("[dispatch-wave] match notifications insert failed:", notifyError.message);
    try {
      await svc.from("metric_events").insert({
        name: "demand.match_notify_failed",
        value: 1,
        tags: { protocolId: args.protocolId, error: notifyError.message.slice(0, 80) },
      });
    } catch { /* 指标失败不阻断 */ }
    return;
  }
  triggerDemandWakeup(svc, {
    demandId: args.demandId,
    protocolId: args.protocolId,
    title: args.title,
    wave: args.wave,
    candidates: args.infos,
  });
}

async function loadWaveByDemand(svc: Svc, demandId: string): Promise<DispatchWaveRow | null> {
  const { data } = await svc
    .from("demand_dispatch_waves")
    .select(WAVE_COLS)
    .eq("demand_id", demandId)
    .maybeSingle();
  return data ? normalizeRow(data as Record<string, unknown>) : null;
}

/** 落波次行（wave1 已推口径由调用方保证顺序：本函数先行落行再推 wave1 更稳）。失败返 null 走旧定时器回落。 */
export async function createDispatchWave(
  svc: Svc,
  input: {
    demandId: string;
    protocolId: string;
    title: string;
    isMultiQuote: boolean;
    wave1: WaveCandidateInfo[];
    wave2: WaveCandidateInfo[];
    nowIso?: string;
  },
): Promise<DispatchWaveRow | null> {
  const nowIso = input.nowIso ?? new Date().toISOString();
  const infoById: Record<string, { distanceM: number; skills: string[] }> = {};
  for (const info of [...input.wave1, ...input.wave2]) {
    infoById[info.providerId] = { distanceM: info.distanceM, skills: info.skills ?? [] };
  }
  const hasWave2 = input.wave2.length > 0;
  try {
    const { data, error } = await svc
      .from("demand_dispatch_waves")
      .insert({
        demand_id: input.demandId,
        protocol_id: input.protocolId || null,
        title: input.title,
        is_multi_quote: input.isMultiQuote,
        wave1_ids: input.wave1.map((i) => i.providerId),
        wave2_ids: input.wave2.map((i) => i.providerId),
        info_by_id: infoById,
        status: hasWave2 ? "wave1_sent" : "wave2_sent",
        wave2_due_at: hasWave2 ? new Date(Date.parse(nowIso) + WAVE2_DELAY_MS).toISOString() : null,
        wave2_sent_at: hasWave2 ? null : nowIso,
      })
      .select(WAVE_COLS)
      .single();
    if (error || !data) return null;
    return normalizeRow(data as Record<string, unknown>);
  } catch {
    return null;
  }
}

/** CAS 认领第二波：wave1_sent -> wave2_sent 成功才返回行（并发/重放第二路恒 null）。 */
export async function claimWave2(svc: Svc, waveId: string): Promise<DispatchWaveRow | null> {
  const nowIso = new Date().toISOString();
  const { data } = await svc
    .from("demand_dispatch_waves")
    .update({ status: "wave2_sent", wave2_sent_at: nowIso, updated_at: nowIso })
    .eq("id", waveId)
    .eq("status", "wave1_sent")
    .select(WAVE_COLS)
    .maybeSingle();
  return data ? normalizeRow(data as Record<string, unknown>) : null;
}

async function isDemandTerminal(svc: Svc, demandId: string | null): Promise<boolean> {
  if (!demandId) return false;
  try {
    const { data: cur } = await svc.from("demands").select("status").eq("id", demandId).maybeSingle();
    const st = String((cur as { status?: string } | null)?.status ?? "").toUpperCase();
    return TERMINAL_DEMAND_STATUSES.includes(st);
  } catch {
    return false;
  }
}

/** 经 CAS 发送第二波（定时器/提前推进/cron 三路共用）：终局单跳过但认领不重复。 */
export async function sendWave2ForRow(
  svc: Svc,
  row: DispatchWaveRow,
): Promise<{ sent: boolean; reason: string }> {
  const claimed = await claimWave2(svc, row.id);
  if (!claimed) return { sent: false, reason: "already_claimed" };
  if (await isDemandTerminal(svc, claimed.demand_id)) return { sent: false, reason: "terminal" };
  const infos: WaveCandidateInfo[] = claimed.wave2_ids.map((pid) => ({
    providerId: pid,
    distanceM: claimed.info_by_id[pid]?.distanceM ?? 0,
    skills: claimed.info_by_id[pid]?.skills ?? [],
  }));
  await notifyWaveCandidates(svc, {
    infos,
    title: claimed.title,
    protocolId: claimed.protocol_id ?? "",
    demandId: claimed.demand_id,
    wave: 2,
    isMultiQuote: claimed.is_multi_quote,
  });
  return { sent: true, reason: "ok" };
}

/** 到期触发（定时器回调与 cron 共用判据）：行不存在/已发 → 不推。 */
export async function notifyWave2Now(
  svc: Svc,
  demandId: string,
): Promise<{ sent: boolean; reason: string }> {
  const row = await loadWaveByDemand(svc, demandId);
  if (!row) return { sent: false, reason: "no_wave_row" };
  if (row.status !== "wave1_sent") return { sent: false, reason: "already_sent" };
  return sendWave2ForRow(svc, row);
}

/** 60s 轻量即时触发：仅作 DB CAS 的快速路径，重启丢失由 cron 到期扫描兜底。 */
export function scheduleWave2Timer(svc: Svc, demandId: string): void {
  const timer = setTimeout(() => {
    void notifyWave2Now(svc, demandId).catch(() => { /* 二波失败大厅/cron 兜底 */ });
  }, WAVE2_DELAY_MS);
  (timer as unknown as { unref?: () => void }).unref?.();
}

/**
 * 活跃在线计数（双口径同值）：供给池任一行在线 + 档案未关 + 心跳未过期（缺心跳不判过期，与 matcher 同口径）。
 */
export async function countActiveOnlineProviders(
  svc: Svc,
  providerIds: string[],
  nowMs = Date.now(),
): Promise<number> {
  const ids = [...new Set(providerIds.filter(Boolean))];
  if (ids.length === 0) return 0;
  const profiles = new Map<string, { isOnline: boolean | null; lastSeenAt: string | null }>();
  const pcOnline = new Set<string>();
  const pcKnown = new Set<string>();
  try {
    const { data } = await svc.from("profiles").select("id, is_online, last_seen_at").in("id", ids);
    for (const r of (data ?? []) as Array<Record<string, unknown>>) {
      profiles.set(String(r.id), {
        isOnline: typeof r.is_online === "boolean" ? r.is_online : null,
        lastSeenAt: typeof r.last_seen_at === "string" ? r.last_seen_at : null,
      });
    }
  } catch { /* 档案缺席按未知放行（与 matcher 同口径） */ }
  try {
    const { data } = await svc.from("provider_categories").select("user_id, is_online").in("user_id", ids);
    for (const r of (data ?? []) as Array<Record<string, unknown>>) {
      pcKnown.add(String(r.user_id));
      if (r.is_online === true) pcOnline.add(String(r.user_id));
    }
  } catch { /* 供给池缺席按未知放行 */ }
  let count = 0;
  for (const id of ids) {
    const prof = profiles.get(id);
    if (prof?.isOnline === false) continue;
    if (pcKnown.has(id) && !pcOnline.has(id)) continue;
    const seenMs = prof?.lastSeenAt ? Date.parse(prof.lastSeenAt) : NaN;
    if (Number.isFinite(seenMs) && nowMs - seenMs > 30 * 60_000) continue;
    count += 1;
  }
  return count;
}

/** 记录服务方拒单（仅 wave1 候选计入）；CAS 以 updated_at 防并发覆盖，失败重读一次。 */
export async function recordDispatchDecline(
  svc: Svc,
  demandId: string,
  providerId: string,
): Promise<{ recorded: boolean; reason: string }> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const row = await loadWaveByDemand(svc, demandId);
    if (!row) return { recorded: false, reason: "no_wave_row" };
    if (!row.wave1_ids.includes(providerId)) return { recorded: false, reason: "not_wave1_candidate" };
    if (row.declined_ids.includes(providerId)) return { recorded: true, reason: "already_declined" };
    const nowIso = new Date().toISOString();
    let q = svc
      .from("demand_dispatch_waves")
      .update({ declined_ids: [...row.declined_ids, providerId], updated_at: nowIso })
      .eq("id", row.id);
    if (row.updated_at) q = q.eq("updated_at", row.updated_at);
    const { data } = await q.select("id");
    if (data && (data as unknown[]).length > 0) return { recorded: true, reason: "ok" };
  }
  return { recorded: false, reason: "cas_conflict" };
}

/** 联动提前推进：wave1 剩余候选全拒单或全离线 → 立即经 CAS 发 wave2。 */
export async function maybeAdvanceWave2(svc: Svc, demandId: string): Promise<boolean> {
  const row = await loadWaveByDemand(svc, demandId);
  if (!row || row.status !== "wave1_sent") return false;
  const remaining = row.wave1_ids.filter((id) => !row.declined_ids.includes(id));
  if (remaining.length === 0) {
    const r = await sendWave2ForRow(svc, row);
    return r.sent;
  }
  const active = await countActiveOnlineProviders(svc, remaining);
  if (active > 0) return false;
  const r = await sendWave2ForRow(svc, row);
  return r.sent;
}

/** cron 到期扫描兜底：wave2_due_at 已到且仍 wave1_sent → 经 CAS 补推。 */
export async function sweepDueWaves(
  svc: Svc,
  nowIso: string,
  limit = 50,
): Promise<{ scanned: number; sent: number; skipped: number }> {
  const { data, error } = await svc
    .from("demand_dispatch_waves")
    .select(WAVE_COLS)
    .eq("status", "wave1_sent")
    .lte("wave2_due_at", nowIso)
    .order("wave2_due_at", { ascending: true })
    .limit(limit);
  if (error) throw new Error(`dispatch wave sweep query failed: ${error.message}`);
  const rows = ((data ?? []) as Array<Record<string, unknown>>).map(normalizeRow);
  let sent = 0;
  for (const row of rows) {
    const r = await sendWave2ForRow(svc, row);
    if (r.sent) sent += 1;
  }
  return { scanned: rows.length, sent, skipped: rows.length - sent };
}

/**
 * 第2-2A刀：买家个人收藏 + 所属家庭固定服务人员集合（仅排序优先，绝不引入池外人员）。
 * 任一查询异常回落空集，排序退回原静态分顺序，不阻断派单。
 */
export async function loadFamiliarProviderIds(
  svc: Svc,
  buyerId: string,
  groupId: string | null,
): Promise<{ fixed: Set<string>; favorites: Set<string> }> {
  const fixed = groupId ? await getFixedProviderIds(svc, groupId).catch(() => new Set<string>()) : new Set<string>();
  let favorites = new Set<string>();
  try {
    const { data } = await svc.from("favorite_providers").select("provider_id").eq("user_id", buyerId).limit(100);
    favorites = new Set(
      ((data ?? []) as Array<{ provider_id?: string }>).map((r) => r.provider_id).filter((v): v is string => typeof v === "string"),
    );
  } catch {
    favorites = new Set<string>();
  }
  return { fixed, favorites };
}

/** 第2-4A刀：从协议 category_fields.bizParams.domainFocus.guided 识别同性别优先请求（home_rules「优先同性别服务者」/ preference「同性别优先」）。 */
export function demandRequestsSameGender(categoryFields: unknown): boolean {
  const cf = (categoryFields && typeof categoryFields === "object" ? categoryFields : {}) as Record<string, unknown>;
  const bp = ((cf.bizParams ?? {}) as Record<string, unknown>) ?? {};
  const guidedSources: unknown[] = [
    ((bp.domainFocus ?? {}) as Record<string, unknown>).guided,
    ((cf.domainFocus ?? {}) as Record<string, unknown>).guided,
    cf.guided,
  ];
  const values: string[] = [];
  for (const guided of guidedSources) {
    if (!Array.isArray(guided)) continue;
    for (const g of guided as Array<Record<string, unknown>>) {
      if ((g.key === "home_rules" || g.key === "preference") && typeof g.value === "string") values.push(g.value);
    }
  }
  if (typeof bp.homeRules === "string") values.push(bp.homeRules);
  if (typeof cf.homeRules === "string") values.push(cf.homeRules as string);
  return values.some((v) => v.includes("优先同性别服务者") || v.includes("同性别优先"));
}

/** 第2-4A刀：批量读 verified_gender（列缺失/异常回空 Map），仅 male/female 计入；绝不抛错阻断派单。 */
export async function loadVerifiedGenders(svc: Svc, userIds: string[]): Promise<Map<string, "male" | "female">> {
  const result = new Map<string, "male" | "female">();
  const ids = [...new Set(userIds.filter((v): v is string => typeof v === "string" && !!v))];
  if (ids.length === 0) return result;
  try {
    const { data, error } = await svc.from("profiles").select("id, verified_gender").in("id", ids);
    if (error) return result;
    for (const r of (data ?? []) as Array<{ id?: unknown; verified_gender?: unknown }>) {
      if (typeof r.id === "string" && (r.verified_gender === "male" || r.verified_gender === "female")) {
        result.set(r.id, r.verified_gender);
      }
    }
  } catch { return new Map(); }
  return result;
}

/** 第2-4A刀四档字典序：家庭固定(0) > 个人收藏(1) > 同性别(2) > 原序(3)，档内保序（池内重排，不删人不引入池外人）。 */
function rankWaveOrder<T>(
  items: T[],
  fixed: ReadonlySet<string>,
  favorites: ReadonlySet<string>,
  sameGender: ReadonlySet<string>,
  getId: (x: T) => string,
): T[] {
  const rank = (x: T) => {
    const id = getId(x);
    return fixed.has(id) ? 0 : favorites.has(id) ? 1 : sameGender.has(id) ? 2 : 3;
  };
  return items
    .map((x, i) => ({ x, i }))
    .sort((a, b) => rank(a.x) - rank(b.x) || a.i - b.i)
    .map((d) => d.x);
}

/** 双边匹配第2切片混合重排注入契约（可选注入保单测零 DB 耦合；缺省动态装配服务层，失败回落原序）。 */
export interface HybridRerankRequest {
  candidates: Array<{ providerId: string; tier: number; distanceM?: number | null }>;
  context: { title?: unknown; description?: unknown; homeRules?: unknown; householdTaboos?: unknown }; }
export type HybridRerankerFn = (req: HybridRerankRequest) => Promise<Array<{ providerId: string }>>;
async function defaultHybridReranker(req: HybridRerankRequest): Promise<Array<{ providerId: string }>> {
  const m = await import("@/lib/matching/hybrid-rerank-service");
  return (await m.buildHybridWaveOrder(req)).map((s) => ({ providerId: s.providerId })); }

/** 档内混合重排应用：注入优先、异常全捕获回原序；结果缺项按原序补尾，绝不丢人/引入池外人。 */
async function applyHybridWaveOrder(
  infos: WaveCandidateInfo[], tierOf: (providerId: string) => number,
  context: HybridRerankRequest["context"], rerank?: HybridRerankerFn,
): Promise<WaveCandidateInfo[]> {
  if (infos.length === 0) return infos;
  try {
    const scored = await (rerank ?? defaultHybridReranker)({
      candidates: infos.map((i) => ({ providerId: i.providerId, tier: tierOf(i.providerId), distanceM: i.distanceM })),
      context,
    });
    const byId = new Map(infos.map((i) => [i.providerId, i]));
    const seen = new Set<string>();
    const out: WaveCandidateInfo[] = [];
    for (const s of scored ?? []) {
      const info = byId.get(s.providerId);
      if (info && !seen.has(s.providerId)) { seen.add(s.providerId); out.push(info); }
    }
    for (const info of infos) if (!seen.has(info.providerId)) out.push(info);
    return out.length ? out : infos;
  } catch { return infos; }
}
/** B 单软信号上下文（标题/描述/协议家庭约定摘要）；任一读取失败回落仅标题，绝不阻断推单。 */
async function loadHybridContext(
  svc: Svc, demandId: string | null, protocolId: string, title: string,
): Promise<HybridRerankRequest["context"]> {
  const ctx: HybridRerankRequest["context"] = { title };
  try {
    if (demandId) {
      const { data } = await svc.from("demands").select("title, description").eq("id", demandId).maybeSingle();
      const d = data as { title?: unknown; description?: unknown } | null;
      if (typeof d?.title === "string" && d.title) ctx.title = d.title;
      if (typeof d?.description === "string") ctx.description = d.description;
    }
    if (protocolId) {
      const { data } = await svc.from("protocols").select("category_fields").eq("id", protocolId).maybeSingle();
      const cf = (data as { category_fields?: unknown } | null)?.category_fields;
      if (cf != null) { ctx.homeRules = cf; ctx.householdTaboos = cf; }
    }
  } catch { /* 上下文缺席按仅标题抽取信号 */ }
  return ctx;
}

/**
 * 波次分发主编排（demands/route autoMatch 调用）：B 单直推 Top8；A 单 Top3 首波 +
 * 持久化/提前合并/60s 定时器/CAS 防重。落行失败回落旧进程内定时器（行为等价）。
 */
export async function dispatchMatchedWaves(
  svc: Svc,
  input: {
    demandId: string | null;
    protocolId: string;
    title: string;
    isMultiQuote: boolean;
    infos: WaveCandidateInfo[];
    rerankHybrid?: HybridRerankerFn;
  },
): Promise<void> {
  const { demandId, protocolId, title, isMultiQuote, infos } = input;
  if (isMultiQuote) {
    // 第2切片 B 路升级：全名单单档混合重排后再截 Top8（无画像中性回落原序）
    const bCtx = await loadHybridContext(svc, demandId, protocolId, title);
    const bInfos = await applyHybridWaveOrder(infos, () => 0, bCtx, input.rerankHybrid);
    await notifyWaveCandidates(svc, { infos: bInfos.slice(0, 8), title, protocolId, demandId, wave: 1, isMultiQuote: true });
    return;
  }
  // 第2-2A刀：切分前在合格候选池内按「家庭固定 → 个人收藏 → 原静态分」稳定重排（池外熟人不引入）。
  let ordered = infos;
  if (demandId) {
    try {
      const { data: dRow } = await svc
        .from("demands")
        .select("demander_id, customer_id, account_group_id, title, description")
        .eq("id", demandId)
        .maybeSingle();
      const d = dRow as { demander_id?: string | null; customer_id?: string | null; account_group_id?: string | null; title?: unknown; description?: unknown } | null;
      const buyerId = d?.customer_id ?? d?.demander_id ?? null;
      if (buyerId) {
        const { fixed, favorites } = await loadFamiliarProviderIds(svc, buyerId, d?.account_group_id ?? null);
        // 第2-4A刀同性别软加权（第三档）：需求含「优先同性别服务者」且买家性别可得时，
        // 与买家 verified_gender 同性别的池内候选列为第三档；无性别/无同性别候选时第三档为空集回落原序。
        const sameGender = new Set<string>();
        let genderCf: unknown = null;
        try {
          const { data: pRow } = await svc.from("protocols").select("category_fields").eq("id", protocolId).maybeSingle();
          const cf = (pRow as { category_fields?: unknown } | null)?.category_fields;
          genderCf = cf ?? null;
          if (demandRequestsSameGender(cf)) {
            const genders = await loadVerifiedGenders(svc, [buyerId, ...infos.map((i) => i.providerId)]);
            const buyerGender = genders.get(buyerId);
            if (buyerGender) {
              for (const i of infos) if (genders.get(i.providerId) === buyerGender) sameGender.add(i.providerId);
            }
          }
        } catch { /* 性别软序异常不阻断派单，sameGender 保持空集回落固定/收藏/静态序 */ }
        ordered = rankWaveOrder(
          sortByHouseholdFixed(infos, fixed, (i) => i.providerId),
          fixed,
          favorites,
          sameGender,
          (i) => i.providerId,
        );
        // 第2切片 A 路升级：四档硬序之上仅同档内混合重排（tier: 固定3/收藏2/同性别1/普通0）
        const tierOf = (pid: string) => (fixed.has(pid) ? 3 : favorites.has(pid) ? 2 : sameGender.has(pid) ? 1 : 0);
        ordered = await applyHybridWaveOrder(ordered, tierOf, {
          title: typeof d?.title === "string" ? d.title : title,
          description: d?.description,
          homeRules: genderCf,
          householdTaboos: genderCf,
        }, input.rerankHybrid);
      }
    } catch {
      ordered = infos;
    }
  }
  const wave1 = ordered.slice(0, 3);
  const wave2 = ordered.slice(3, 8);
  // 先落行后推 wave1：落行失败回落旧路径（推 wave1 + 进程内定时器推 wave2）
  const waveRow = demandId
    ? await createDispatchWave(svc, { demandId, protocolId, title, isMultiQuote: false, wave1, wave2 })
    : null;
  await notifyWaveCandidates(svc, { infos: wave1, title, protocolId, demandId, wave: 1, isMultiQuote: false });
  if (wave2.length === 0) return;
  if (!waveRow || !demandId) {
    const timer = setTimeout(() => {
      void (async () => {
        if (await isDemandTerminal(svc, demandId)) return;
        await notifyWaveCandidates(svc, { infos: wave2, title, protocolId, demandId, wave: 2, isMultiQuote: false });
      })().catch(() => { /* 二波失败大厅兜底 */ });
    }, WAVE2_DELAY_MS);
    (timer as unknown as { unref?: () => void }).unref?.();
    return;
  }
  const activeWave1 = await countActiveOnlineProviders(svc, wave1.map((i) => i.providerId));
  if (activeWave1 < wave1.length) {
    await sendWave2ForRow(svc, waveRow);
    return;
  }
  scheduleWave2Timer(svc, demandId);
}
