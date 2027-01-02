/**
 * 管家只读工具执行器（第 5 切片，仅服务端）：按白名单计划查真实记录，
 * 输出前端审计轨迹（toolTrace）与喂给模型的脱敏观测（promptObservations）。
 * 铁律：游客仅行情工具；所有输出绝不含手机号/门牌/真实姓名/证件 URL/单人坐标/UUID。
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { getServiceClient } from "@/lib/supabase-client";
import { listMyHouseholds } from "@/lib/household/service";
import { sanitizeHouseholdSummary } from "@/lib/concierge/logic";
import { resolveCanonicalCategory } from "@/base/order/canonical-categories";
import { suggestPrice } from "@/base/pricing/suggest-price";
import { fetchMarketReference } from "@/lib/pricing/market-calibration";
import { matchNearby } from "@/modules/m05-geo-index/geo-service";
import { resolvePiiPlaintext } from "@/base/safe/pii-crypto";
import { ensurePiiKeyConfigured } from "@/lib/pii-key";
import { maskProviderLabel, stripPotentialPiiText } from "@/base/concierge/space-projector";
import {
  TOOL_LABELS, validateToolPlan,
  type ConciergeReadTool, type ToolCall, type ToolTraceStep,
} from "@/base/concierge/harness";

type Svc = SupabaseClient;
function svcOf(svc?: Svc): Svc { return svc ?? getServiceClient(); }

export interface ToolRunnerInput {
  toolCalls: ToolCall[];
  userId: string | null;
  householdGroupId?: string | null;
  messageText: string;
  svc?: Svc;
}

export interface ToolRunnerResult {
  toolTrace: ToolTraceStep[];
  promptObservations: string;
  executedTools: ConciergeReadTool[];
}

function maskedName(pf: Record<string, unknown> | undefined): string {
  if (!pf) return "合规服务者";
  const nm = typeof pf.name === "string" ? pf.name.trim() : "";
  try {
    ensurePiiKeyConfigured();
    const plain = resolvePiiPlaintext(typeof pf.verification_real_name === "string" ? pf.verification_real_name : null);
    if (pf.verification_status === "approved" && plain && nm && nm === plain.trim()) return `${nm.slice(0, 1)}**`;
  } catch { /* 脱敏失败回落昵称清洗 */ }
  return maskProviderLabel(nm || "合规服务者");
}

async function loadProfiles(client: Svc, ids: string[]): Promise<Map<string, Record<string, unknown>>> {
  const map = new Map<string, Record<string, unknown>>();
  if (!ids.length) return map;
  const { data } = await client.from("profiles")
    .select("id, name, verification_status, verification_real_name, is_online, latitude, longitude")
    .in("id", ids);
  for (const pf of (data ?? []) as Array<Record<string, unknown>>) map.set(String(pf.id), pf);
  return map;
}

async function loadPoliceSet(client: Svc, ids: string[]): Promise<Set<string>> {
  const set = new Set<string>();
  if (!ids.length) return set;
  const { data } = await client.from("provider_qualifications")
    .select("user_id, verified, expires_at").in("user_id", ids)
    .eq("qualification_type", "police_clearance").eq("category", "general");
  const now = Date.now();
  for (const q of (data ?? []) as Array<Record<string, unknown>>) {
    const exp = q.expires_at ? Date.parse(String(q.expires_at)) : NaN;
    if (q.verified === true && (Number.isNaN(exp) || exp > now)) set.add(String(q.user_id));
  }
  return set;
}

function supplyTier(count: number | null): string {
  if (count === null) return "附近供给暂未核查到";
  if (count <= 0) return "附近暂无可用供给";
  if (count <= 4) return "附近可用供给较少";
  if (count <= 19) return "附近有一些可用供给";
  return "附近可用供给充足";
}

async function runActiveOrders(client: Svc, userId: string): Promise<{ lines: string[]; summary: string }> {
  const { data: demandRows } = await client.from("demands")
    .select("id, title, status").eq("demander_id", userId)
    .in("status", ["OPEN", "BOOKED", "ASSIGNED"]).order("created_at", { ascending: false }).limit(20);
  const demands = (demandRows ?? []) as Array<Record<string, unknown>>;
  const demandIds = demands.map((d) => String(d.id));
  let quoteCount = 0;
  if (demandIds.length) {
    const { data: quotes } = await client.from("demand_quotes")
      .select("id").in("demand_id", demandIds).eq("status", "pending").limit(100);
    quoteCount = (quotes ?? []).length;
  }
  const { data: heldRows } = await client.from("contracts")
    .select("id, fund_status").eq("customer_id", userId)
    .in("fund_status", ["PENDING_HELD", "HELD"]).limit(50);
  const held = (heldRows ?? []) as Array<Record<string, unknown>>;
  const pendingHeld = held.filter((c) => c.fund_status === "PENDING_HELD").length;
  const inProgress = held.filter((c) => c.fund_status === "HELD").length;
  const titles = demands.slice(0, 3).map((d) => stripPotentialPiiText(d.title)).filter(Boolean);
  const lines = [
    `本人活跃需求 ${demands.length} 单，待选报价 ${quoteCount} 份，待托管合同 ${pendingHeld} 份，履约中合同 ${inProgress} 份。`,
    ...(titles.length ? [`最近的需求：${titles.join("；")}`] : []),
  ];
  return { lines, summary: `活跃需求 ${demands.length} 单 · 待选报价 ${quoteCount} 份 · 待托管 ${pendingHeld} 份` };
}

async function runSettledHistory(client: Svc, userId: string): Promise<{ lines: string[]; summary: string }> {
  const { data: rows } = await client.from("contracts")
    .select("id, provider_id, amount, settled_at").eq("customer_id", userId).eq("fund_status", "SETTLED")
    .order("settled_at", { ascending: false }).limit(200);
  const settled = (rows ?? []) as Array<Record<string, unknown>>;
  const shown = settled.slice(0, 5);
  const pids = [...new Set(shown.map((c) => String(c.provider_id ?? "")).filter(Boolean))];
  const profiles = await loadProfiles(client, pids);
  const latest = shown[0];
  const latestAmount = typeof latest?.amount === "number" ? latest.amount : null;
  const latestProvider = latest ? maskedName(profiles.get(String(latest.provider_id ?? ""))) : null;

  const myIds = new Set(settled.map((c) => String(c.id)));
  let briefingCount = 0;
  try {
    const { data: logs } = await client.from("evidence_log").select("payload")
      .eq("event_type", "safety_briefing").order("created_at", { ascending: false }).limit(100);
    const seen = new Set<string>();
    for (const r of (logs ?? []) as Array<{ payload?: Record<string, unknown> }>) {
      const cid = String(r.payload?.contract_id ?? "");
      if (cid && myIds.has(cid) && !seen.has(cid)) { seen.add(cid); briefingCount += 1; }
    }
  } catch { /* 简报计数失败按 0 */ }

  const lines = [
    `本人已结案委托共 ${settled.length} 单${settled.length >= 200 ? "（仅统计最近 200 单）" : ""}，其中含安全简报的共 ${briefingCount} 单。`,
    ...(latest ? [`最近一单实付约 ¥${latestAmount ?? "未记录"}，服务者 ${latestProvider}。`] : []),
  ];
  return { lines, summary: `已结案 ${settled.length} 单 · 含安全简报 ${briefingCount} 单` };
}

async function runFixedProviders(client: Svc, userId: string, householdGroupId?: string | null): Promise<{ lines: string[]; summary: string }> {
  const mine = await listMyHouseholds(client, userId).catch(() => []);
  const groupIds = [...new Set([householdGroupId ?? "", ...mine.map((h) => h.group.id)].filter(Boolean))];
  if (!groupIds.length) return { lines: ["还没有家庭固定熟人记录。"], summary: "暂无固定熟人" };
  const { data: fixedRows } = await client.from("household_fixed_providers")
    .select("provider_id").in("group_id", groupIds).limit(50);
  const providerIds = [...new Set(((fixedRows ?? []) as Array<Record<string, unknown>>).map((r) => String(r.provider_id ?? "")).filter(Boolean))];
  if (!providerIds.length) return { lines: ["家庭里还没有收藏固定服务人员。"], summary: "暂无固定熟人" };

  const profiles = await loadProfiles(client, providerIds);
  const { data: catRows } = await client.from("provider_categories")
    .select("user_id, is_online").in("user_id", providerIds);
  const onlineCats = new Set<string>();
  const hasCatRow = new Set<string>();
  for (const r of (catRows ?? []) as Array<Record<string, unknown>>) {
    hasCatRow.add(String(r.user_id));
    if (r.is_online === true) onlineCats.add(String(r.user_id));
  }
  const policeSet = await loadPoliceSet(client, providerIds);
  const details: string[] = [];
  let onlineCount = 0;
  for (const pid of providerIds) {
    const pf = profiles.get(pid);
    const isOnline = pf?.is_online !== false && hasCatRow.has(pid) && onlineCats.has(pid);
    if (isOnline) onlineCount += 1;
    const badges = [
      pf?.verification_status === "approved" ? "实名已核" : null,
      policeSet.has(pid) ? "无犯罪核验" : null,
    ].filter(Boolean).join("、");
    details.push(`${maskedName(pf)}：${isOnline ? "在线" : "暂不在线"}${badges ? `（${badges}）` : ""}`);
  }
  const lines = [
    `家庭固定熟人共 ${providerIds.length} 位，其中在线 ${onlineCount} 位。`,
    details.slice(0, 6).join("；"),
  ];
  return { lines, summary: `固定熟人 ${providerIds.length} 位 · 在线 ${onlineCount} 位` };
}

async function runMarket(client: Svc, userId: string | null, messageText: string): Promise<{ lines: string[]; summary: string }> {
  const canon = resolveCanonicalCategory(messageText);
  const categoryName = canon?.name ?? "该品类";
  const price = suggestPrice({ category: `${categoryName} ${messageText}` });
  const priceLine = `「${categoryName}」参考区间 ¥${price.minYuan}~¥${price.maxYuan}，建议约 ¥${price.recommendedYuan}（${price.tierLabel ?? price.basis[0] ?? "规则测算"}）。`;

  let marketLine = "";
  try {
    const ref = await fetchMarketReference(client, categoryName, new Date());
    if (ref) marketLine = `近 30 天真实成交样本 ${ref.n} 单，中间一半的价格大致在 ¥${ref.p25}~¥${ref.p75}，中位约 ¥${ref.marketYuan ?? ref.p50}。`;
  } catch { /* 行情样本读取失败只给规则区间 */ }

  let tier = supplyTier(null);
  if (userId) {
    try {
      const profiles = await loadProfiles(client, [userId]);
      const me = profiles.get(userId);
      const lat = typeof me?.latitude === "number" ? me.latitude : null;
      const lng = typeof me?.longitude === "number" ? me.longitude : null;
      if (lat !== null && lng !== null) {
        const rows = await matchNearby({ lat, lng, radiusKm: 10, category: canon?.id ?? categoryName, limit: 200 }).catch(() => []);
        tier = supplyTier(rows.filter((r) => r.is_online !== false).length);
      }
    } catch { /* 坐标/RPC 异常不阻塞行情主答 */ }
  }

  const lines = [priceLine, ...(marketLine ? [marketLine] : []), `${tier}（10 公里内聚合口径，不含任何个人信息）。`];
  return { lines, summary: `已查${categoryName}行情区间与附近供给概览` };
}

async function runHouseholdProfile(client: Svc, userId: string): Promise<{ lines: string[]; summary: string }> {
  const mine = await listMyHouseholds(client, userId).catch(() => []);
  const first = mine[0];
  const lines: string[] = [];
  if (first) {
    const summary = sanitizeHouseholdSummary(first.group.shared_assets);
    const entries = Object.entries(summary).filter(([, v]) => v.trim());
    lines.push(entries.length
      ? `家庭档案已生效条目：${entries.map(([k, v]) => `${k}：${stripPotentialPiiText(v).slice(0, 60)}`).join("；")}`
      : "家庭档案暂无已生效条目。");
  } else {
    lines.push("还没有家庭档案。");
  }

  const { data: goalRows } = await client.from("concierge_goals")
    .select("title, category, next_run_at, cadence").eq("user_id", userId).eq("status", "active")
    .order("next_run_at", { ascending: true }).limit(10);
  const goals = (goalRows ?? []) as Array<Record<string, unknown>>;
  if (goals.length) {
    const goalText = goals.slice(0, 4).map((g) => {
      const name = resolveCanonicalCategory(String(g.category ?? ""))?.name ?? stripPotentialPiiText(g.category) ?? "生活服务";
      const when = typeof g.next_run_at === "string" ? g.next_run_at.slice(0, 10) : "待排期";
      return `${stripPotentialPiiText(g.title) || name}（下一次 ${when}）`;
    }).join("；");
    lines.push(`生效中的长期委托 ${goals.length} 条：${goalText}`);
  } else {
    lines.push("当前没有生效中的长期委托。");
  }

  const { data: ws } = await client.from("concierge_workspaces")
    .select("distilled_memory").eq("user_id", userId).maybeSingle();
  const items = Array.isArray((ws as { distilled_memory?: unknown } | null)?.distilled_memory)
    ? ((ws as { distilled_memory: Array<{ summary?: unknown }> }).distilled_memory)
    : [];
  const mem = items.map((i) => stripPotentialPiiText(i?.summary)).filter(Boolean).slice(0, 5);
  if (mem.length) lines.push(`小肥肥记住的习惯备忘：${mem.join("；")}`);

  return { lines, summary: first ? `已核家庭档案 · 长期委托 ${goals.length} 条` : "暂无家庭档案" };
}

/** 执行白名单工具计划（内部再校验证：游客只放行行情，至多 3 个）。 */
export async function executeConciergeTools(input: ToolRunnerInput): Promise<ToolRunnerResult> {
  const client = svcOf(input.svc);
  const isGuest = !input.userId;
  const plan = validateToolPlan(input.toolCalls, isGuest);
  const trace: ToolTraceStep[] = [];
  const observationBlocks: string[] = [];
  for (const call of plan) {
    const tool = call.tool;
    let result: { lines: string[]; summary: string };
    try {
      if (tool === "lookup_active_orders" && input.userId) result = await runActiveOrders(client, input.userId);
      else if (tool === "lookup_settled_history" && input.userId) result = await runSettledHistory(client, input.userId);
      else if (tool === "check_fixed_providers_status" && input.userId) result = await runFixedProviders(client, input.userId, input.householdGroupId);
      else if (tool === "estimate_category_market") result = await runMarket(client, input.userId, input.messageText);
      else if (tool === "inspect_household_profile" && input.userId) result = await runHouseholdProfile(client, input.userId);
      else continue;
    } catch {
      result = { lines: [`${TOOL_LABELS[tool]}暂时没查到，稍后再试。`], summary: `${TOOL_LABELS[tool]}未查到` };
    }
    trace.push({ tool, label: TOOL_LABELS[tool], summary: result.summary });
    observationBlocks.push(`【${TOOL_LABELS[tool]}】\n${result.lines.join("\n")}`);
  }
  return {
    toolTrace: trace,
    promptObservations: observationBlocks.join("\n\n"),
    executedTools: trace.map((t) => t.tool),
  };
}
