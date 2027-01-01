/**
 * 协办空间服务层（第 4 切片，仅服务端）：真实战绩计数、公开白名单快照、私密工作台聚合。
 * 公开面只经 space-projector 投影（零 UUID/门牌/联系方式）；私密面带合同直达与邀请码。
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { getServiceClient } from "@/lib/supabase-client";
import { listMyHouseholds } from "@/lib/household/service";
import { parseTermsObject } from "@/lib/warranty/core";
import { resolvePiiPlaintext } from "@/base/safe/pii-crypto";
import { ensurePiiKeyConfigured } from "@/lib/pii-key";
import { resolveCanonicalCategory } from "@/base/order/canonical-categories";
import {
  buildSharedSpaceSnapshot,
  maskProviderLabel,
  stripPotentialPiiText,
  type PublicSharedSpaceSnapshot,
  type SpaceGoalRaw,
  type SpaceScheduleRaw,
} from "@/base/concierge/space-projector";
import type {
  ConciergeSharedSpaceLite, HouseholdContractLite, PrivateSpaceWorkspace, SharedSpaceHouseholdInfo,
} from "./types";

type Svc = SupabaseClient;
function svcOf(svc?: Svc): Svc { return svc ?? getServiceClient(); }

function maskedName(pf: Record<string, unknown> | undefined): string {
  if (!pf) return "合规服务者";
  const nm = typeof pf.name === "string" ? pf.name.trim() : "";
  try {
    ensurePiiKeyConfigured();
    const plain = resolvePiiPlaintext(typeof pf.verification_real_name === "string" ? pf.verification_real_name : null);
    if (pf.verification_status === "approved" && plain && nm && nm === plain.trim()) return `${nm.slice(0, 1)}**`;
  } catch { /* 脱敏失败回落昵称原样 */ }
  return maskProviderLabel(nm || "合规服务者");
}

function categoryNameOf(terms: unknown, title: string): string {
  const obj = parseTermsObject(terms);
  const raw = typeof obj.category === "string" && obj.category ? obj.category : title;
  return resolveCanonicalCategory(raw)?.name ?? stripPotentialPiiText(raw) ?? "生活服务";
}

function titleOf(terms: unknown, fallback: string): string {
  const obj = parseTermsObject(terms);
  return stripPotentialPiiText(typeof obj.title === "string" ? obj.title : "") || fallback;
}

function dateSlice(v: unknown): string | null {
  return typeof v === "string" && v.length >= 10 ? v.slice(0, 10) : null;
}

const FUND_LABEL: Record<string, string> = {
  PENDING_HELD: "待托管确认", HELD: "履约进行中", COMPLETED: "已完成待评价", SATISFACTION_HELD: "已完成待评价",
};

export interface ConciergeSharedSpaceRow {
  id: string; user_id: string; household_group_id: string | null; share_token: string;
  title: string; butler_name: string;
  include_upcoming_goals: boolean; include_active_progress: boolean; include_impact_stats: boolean;
  status: string; view_count: number; created_at: string; updated_at: string;
}

export function toSpaceLite(row: ConciergeSharedSpaceRow): ConciergeSharedSpaceLite {
  return {
    id: row.id, title: row.title, butlerName: row.butler_name, shareToken: row.share_token,
    householdGroupId: row.household_group_id ?? null,
    includeUpcomingGoals: row.include_upcoming_goals !== false,
    includeActiveProgress: row.include_active_progress !== false,
    includeImpactStats: row.include_impact_stats !== false,
    status: row.status, viewCount: Number(row.view_count ?? 0) || 0,
    createdAt: row.created_at, updatedAt: row.updated_at,
  };
}

interface SpaceAggregates {
  settledCount: number; activeGoalsCount: number; safetyChecksVerifiedCount: number;
  householdRulesCount: number; scheduleItems: SpaceScheduleRaw[]; upcomingGoals: SpaceGoalRaw[];
  household: SharedSpaceHouseholdInfo | null; groupIds: string[];
}

async function loadAggregates(userId: string, client: Svc): Promise<SpaceAggregates> {
  const mine = await listMyHouseholds(client, userId).catch(() => [] as Awaited<ReturnType<typeof listMyHouseholds>>);
  const first = mine[0] ?? null;
  const groupIds = mine.map((h) => h.group.id);
  const household: SharedSpaceHouseholdInfo | null = first
    ? { groupId: first.group.id, name: stripPotentialPiiText(first.group.name) || "我们家", memberCount: first.memberCount, myRole: first.myRole, inviteCode: first.group.invite_code }
    : null;
  const sharedAssets = (first?.group.shared_assets ?? {}) as Record<string, unknown>;
  const householdRulesCount = Object.values(sharedAssets).filter((v) => typeof v === "string" && v.trim().length > 0).length;

  const { data: settledRows } = await client.from("contracts")
    .select("id, provider_id, terms, settled_at")
    .eq("customer_id", userId).eq("fund_status", "SETTLED")
    .order("settled_at", { ascending: false }).limit(200);
  const settled = (settledRows ?? []) as Array<Record<string, unknown>>;

  const { data: scheduleOut } = await client.from("contracts")
    .select("id, provider_id, fund_status, terms, updated_at")
    .eq("customer_id", userId).in("fund_status", ["PENDING_HELD", "HELD", "COMPLETED", "SATISFACTION_HELD"])
    .order("updated_at", { ascending: false }).limit(6);
  const scheduleRows = (scheduleOut ?? []) as Array<Record<string, unknown>>;

  const { data: goalRows } = await client.from("concierge_goals")
    .select("title, category, next_run_at").eq("user_id", userId).eq("status", "active")
    .order("next_run_at", { ascending: true }).limit(50);
  const goalAll = (goalRows ?? []) as Array<Record<string, unknown>>;
  const upcomingGoals: SpaceGoalRaw[] = goalAll.slice(0, 3).map((g) => ({
    title: stripPotentialPiiText(g.title),
    categoryName: resolveCanonicalCategory(String(g.category ?? ""))?.name ?? stripPotentialPiiText(g.category),
    dateLabel: dateSlice(g.next_run_at),
  }));

  const providerIds = [...new Set([...settled, ...scheduleRows].map((c) => String(c.provider_id ?? "")).filter(Boolean))];
  const profileById = new Map<string, Record<string, unknown>>();
  if (providerIds.length) {
    const { data: profs } = await client.from("profiles")
      .select("id, name, verification_status, verification_real_name").in("id", providerIds);
    for (const pf of (profs ?? []) as Array<Record<string, unknown>>) profileById.set(String(pf.id), pf);
  }
  const policeSet = new Set<string>();
  if (providerIds.length) {
    const { data: quals } = await client.from("provider_qualifications")
      .select("user_id, verified, expires_at").in("user_id", providerIds)
      .eq("qualification_type", "police_clearance").eq("category", "general");
    const nowMs = Date.now();
    for (const q of (quals ?? []) as Array<Record<string, unknown>>) {
      const exp = q.expires_at ? Date.parse(String(q.expires_at)) : NaN;
      if (q.verified === true && (Number.isNaN(exp) || exp > nowMs)) policeSet.add(String(q.user_id));
    }
  }

  // 安全核验守护 = 已结算中实名/无犯罪服务单数 + 本人合同含安全简报次数（真实计数）。
  const { data: myContracts } = await client.from("contracts").select("id").eq("customer_id", userId).limit(200);
  const myContractIds = new Set(((myContracts ?? []) as Array<Record<string, unknown>>).map((c) => String(c.id)));
  const briefingContractIds = new Set<string>();
  try {
    const { data: logs } = await client.from("evidence_log").select("payload")
      .eq("event_type", "safety_briefing").order("created_at", { ascending: false }).limit(100);
    for (const r of (logs ?? []) as Array<{ payload?: Record<string, unknown> }>) {
      const cid = String(r.payload?.contract_id ?? "");
      if (cid && myContractIds.has(cid)) briefingContractIds.add(cid);
    }
  } catch { /* 简报读取失败按 0 计 */ }
  const verifiedSettled = settled.filter((c) => {
    const pid = String(c.provider_id ?? "");
    return profileById.get(pid)?.verification_status === "approved" || policeSet.has(pid);
  }).length;
  const safetyChecksVerifiedCount = verifiedSettled + briefingContractIds.size;

  const scheduleItems: SpaceScheduleRaw[] = scheduleRows.map((c) => {
    const pid = String(c.provider_id ?? "");
    const pf = profileById.get(pid);
    const catName = categoryNameOf(c.terms, "");
    const badges: string[] = [];
    if (pf?.verification_status === "approved") badges.push("实名已核");
    if (policeSet.has(pid)) badges.push("无犯罪核验");
    if (briefingContractIds.has(String(c.id))) badges.push("含安全简报");
    return {
      title: titleOf(c.terms, catName),
      categoryName: catName,
      statusLabel: FUND_LABEL[String(c.fund_status ?? "")] ?? "进行中",
      providerLabel: maskedName(pf),
      badges,
      dateLabel: dateSlice(c.updated_at),
    };
  });

  return {
    settledCount: settled.length, activeGoalsCount: goalAll.length, safetyChecksVerifiedCount,
    householdRulesCount, scheduleItems, upcomingGoals, household, groupIds,
  };
}

/** 私密工作台聚合（登录专属）：真实战绩 + 共享链接 + 家庭信息 + 协同合同摘要。 */
export async function loadPrivateSpaceWorkspace(userId: string, svc?: Svc): Promise<PrivateSpaceWorkspace> {
  const client = svcOf(svc);
  const agg = await loadAggregates(userId, client);
  const snapshot = buildSharedSpaceSnapshot({
    includeImpactStats: true, includeActiveProgress: true, includeUpcomingGoals: true,
    settledCount: agg.settledCount, activeGoalsCount: agg.activeGoalsCount,
    safetyChecksVerifiedCount: agg.safetyChecksVerifiedCount, householdRulesCount: agg.householdRulesCount,
    scheduleItems: agg.scheduleItems, upcomingGoals: agg.upcomingGoals,
  });

  const { data: spaceRows } = await client.from("concierge_shared_spaces").select("*")
    .eq("user_id", userId).order("updated_at", { ascending: false }).limit(20);
  const spaces = ((spaceRows ?? []) as ConciergeSharedSpaceRow[]).map(toSpaceLite);

  let householdContracts: HouseholdContractLite[] = [];
  try {
    let query = client.from("contracts")
      .select("id, demand_id, provider_id, amount, fund_status, terms, settled_at, updated_at, customer_id")
      .in("fund_status", ["PENDING_HELD", "HELD", "SATISFACTION_HELD", "COMPLETED"])
      .order("updated_at", { ascending: false }).limit(30);
    query = agg.groupIds.length
      ? query.or(`customer_id.eq.${userId},account_group_id.in.(${agg.groupIds.join(",")})`)
      : query.eq("customer_id", userId);
    const { data: cRows } = await query;
    const rows = (cRows ?? []) as Array<Record<string, unknown>>;
    const pids = [...new Set(rows.map((c) => String(c.provider_id ?? "")).filter(Boolean))];
    const profMap = new Map<string, Record<string, unknown>>();
    if (pids.length) {
      const { data: profs } = await client.from("profiles").select("id, name, verification_status, verification_real_name").in("id", pids);
      for (const pf of (profs ?? []) as Array<Record<string, unknown>>) profMap.set(String(pf.id), pf);
    }
    householdContracts = rows.slice(0, 10).map((c) => {
      const catName = categoryNameOf(c.terms, "");
      return {
        contractId: String(c.id),
        demandId: c.demand_id ? String(c.demand_id) : null,
        title: titleOf(c.terms, catName),
        categoryName: catName,
        amountYuan: typeof c.amount === "number" ? c.amount : null,
        fundStatus: String(c.fund_status ?? ""),
        counterpartyName: maskedName(profMap.get(String(c.provider_id ?? ""))),
        settledAt: typeof c.settled_at === "string" ? c.settled_at : null,
      };
    });
  } catch { /* 协同合同读取失败按空列表降级 */ }

  return { stats: snapshot.impactStats, spaces, household: agg.household, householdContracts };
}

async function viewerSharesHousehold(client: Svc, viewerId: string, ownerId: string): Promise<boolean> {
  if (viewerId === ownerId) return true;
  try {
    const { data: mine } = await client.from("group_members").select("group_id").eq("user_id", viewerId);
    const myGroups = new Set(((mine ?? []) as Array<Record<string, unknown>>).map((r) => String(r.group_id)));
    if (!myGroups.size) return false;
    const { data: theirs } = await client.from("group_members").select("group_id").eq("user_id", ownerId);
    return ((theirs ?? []) as Array<Record<string, unknown>>).some((r) => myGroups.has(String(r.group_id)));
  } catch { return false; }
}

/** 公开快照（按 token）：失效返回 null；非阻塞计数；同家庭登录访客只多一个布尔标记。 */
export async function loadPublicSharedSpaceByToken(
  shareToken: string, viewerUserId?: string | null, svc?: Svc,
): Promise<PublicSharedSpaceSnapshot | null> {
  const client = svcOf(svc);
  const token = stripPotentialPiiText(shareToken).slice(0, 64);
  if (!token) return null;
  const { data } = await client.from("concierge_shared_spaces").select("*")
    .eq("share_token", token).eq("status", "active").maybeSingle();
  const row = data as ConciergeSharedSpaceRow | null;
  if (!row) return null;
  await client.from("concierge_shared_spaces")
    .update({ view_count: (Number(row.view_count ?? 0) || 0) + 1 })
    .eq("id", row.id)
    .then(() => {}, () => {});
  const agg = await loadAggregates(row.user_id, client);
  const isHouseholdMember = viewerUserId ? await viewerSharesHousehold(client, viewerUserId, row.user_id) : false;
  return buildSharedSpaceSnapshot({
    title: row.title, butlerName: row.butler_name,
    includeUpcomingGoals: row.include_upcoming_goals !== false,
    includeActiveProgress: row.include_active_progress !== false,
    includeImpactStats: row.include_impact_stats !== false,
    settledCount: agg.settledCount, activeGoalsCount: agg.activeGoalsCount,
    safetyChecksVerifiedCount: agg.safetyChecksVerifiedCount, householdRulesCount: agg.householdRulesCount,
    scheduleItems: agg.scheduleItems, upcomingGoals: agg.upcomingGoals,
    isHouseholdMember,
  });
}

export type { ConciergeSharedSpaceLite };
