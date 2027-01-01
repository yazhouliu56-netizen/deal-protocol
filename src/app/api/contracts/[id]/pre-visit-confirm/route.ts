import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { resolveFamilyPayerAccess } from "@/lib/household/family-access";
import { loadPublicTrustProfile } from "@/lib/trust/public-profile";
import { computeEvidenceHash } from "@/base/safe/evidence-chain";

/**
 * 第2-2B刀 行前确认与防伪工牌读口（零迁移，复用 evidence_log）：GET 当事方/管理员/同家庭户主·代付人
 * 读最新确认留痕、预约时段、禁忌摘要与零 PII digitalId；POST 仅服务方幂等确认并通知买家/代付家属。
 * 与 DEPARTED 解耦：只留痕展示，绝不修改 status 守卫。
 */
type Svc = ReturnType<typeof getServiceClient>;
interface ContractRow { id: string; customer_id: string | null; provider_id: string | null; demand_id: string | null; account_group_id: string | null; terms: unknown }

function parseTerms(raw: unknown): Record<string, unknown> {
  if (!raw) return {};
  if (typeof raw === "string") {
    try { const v = JSON.parse(raw) as unknown; return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {}; } catch { return {}; }
  }
  return typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
}
function strOrNull(v: unknown): string | null { return typeof v === "string" && v ? v : null; }

async function loadContractDemand(svc: Svc, contractId: string) {
  const { data: contract } = await svc.from("contracts")
    .select("id, customer_id, provider_id, demand_id, account_group_id, terms").eq("id", contractId).maybeSingle();
  const c = contract as ContractRow | null;
  if (!c) return { contract: null, demand: null, protocolFields: {} as Record<string, unknown> };
  let demand: Record<string, unknown> | null = null;
  if (c.demand_id) {
    const { data: dRow } = await svc.from("demands")
      .select("id, status, timeslot_start, timeslot_end, arrival_code, account_group_id, protocol_id").eq("id", c.demand_id).maybeSingle();
    demand = (dRow as Record<string, unknown> | null) ?? null;
  }
  let protocolFields: Record<string, unknown> = {};
  const protocolId = strOrNull(demand?.protocol_id);
  if (protocolId) {
    const { data: pRow } = await svc.from("protocols").select("category_fields").eq("id", protocolId).maybeSingle();
    protocolFields = ((pRow as { category_fields?: Record<string, unknown> } | null)?.category_fields ?? {}) as Record<string, unknown>;
  }
  return { contract: c, demand, protocolFields };
}

async function fetchConfirmRows(svc: Svc) {
  const { data: rows } = await svc.from("evidence_log").select("payload, created_at")
    .eq("event_type", "pre_visit_confirm").order("created_at", { ascending: false }).limit(20);
  return (rows ?? []) as Array<{ payload?: Record<string, unknown>; created_at?: string | null }>;
}
function latestConfirm(rows: Array<{ payload?: Record<string, unknown>; created_at?: string | null }>, contractId: string) {
  const f = rows.find((r) => r.payload?.contract_id === contractId);
  return f ? { confirmedAt: strOrNull(f.payload?.confirmed_at) ?? f.created_at ?? null, ackBoundaries: f.payload?.ack_boundaries === true } : null;
}

async function loadDigitalId(svc: Svc, contractId: string, providerId: string | null, arrivalCode: string | null) {
  if (!providerId) return null;
  try {
    const dto = await loadPublicTrustProfile(svc, providerId);
    return dto ? { displayName: dto.displayName, verified: dto.verified, verifiedLabel: dto.verifiedLabel, contractShortCode: contractId.slice(-6), arrivalCode } : null;
  } catch { return null; }
}

async function notifyFamily(svc: Svc, c: ContractRow, demand: Record<string, unknown> | null, excludeUserId: string) {
  const targets = new Set<string>();
  if (c.customer_id) targets.add(c.customer_id);
  const groupId = c.account_group_id ?? strOrNull(demand?.account_group_id);
  if (groupId) {
    const [{ data: memberRows }, { data: groupRow }] = await Promise.all([
      svc.from("group_members").select("user_id, member_role").eq("group_id", groupId),
      svc.from("account_groups").select("owner_user_id").eq("id", groupId).maybeSingle(),
    ]);
    const ownerId = (groupRow as { owner_user_id?: string | null } | null)?.owner_user_id ?? null;
    if (ownerId) targets.add(ownerId);
    for (const m of (memberRows ?? []) as Array<{ user_id: string; member_role: string }>) if (m.member_role === "payer_admin") targets.add(m.user_id);
  }
  targets.delete(excludeUserId);
  if (targets.size === 0) return;
  await svc.from("notifications").insert([...targets].map((uid) => ({
    user_id: uid, title: "服务者已完成行前确认", content: "服务者已完成行前确认并核对上门红线，将按时赴约。",
    type: "contract_update", link_url: `/workspace/contracts/${c.id}`, metadata: { contractId: c.id, demandId: c.demand_id, category: "order" },
  })));
}

export const GET = withAuth(async (_req: Request, user, ...args: unknown[]) => {
  const { id: contractId } = await (args[0] as { params: Promise<{ id: string }> }).params;
  const svc = getServiceClient();
  const { contract: c, demand, protocolFields } = await loadContractDemand(svc, contractId);
  if (!c) return NextResponse.json({ error: "合同不存在", code: "NOT_FOUND" }, { status: 404 });
  let allowed = user.id === c.customer_id || user.id === c.provider_id;
  if (!allowed) {
    const { data: prof } = await svc.from("profiles").select("role").eq("id", user.id).maybeSingle();
    if ((prof as { role?: string } | null)?.role === "admin") allowed = true;
    else {
      const access = await resolveFamilyPayerAccess(svc, { actorId: user.id, buyerId: c.customer_id, groupId: c.account_group_id ?? strOrNull(demand?.account_group_id) });
      allowed = access.allowed;
    }
  }
  if (!allowed) return NextResponse.json({ error: "无权查看该合同行前信息", code: "FORBIDDEN" }, { status: 403 });

  const terms = parseTerms(c.terms);
  const biz = (protocolFields.bizParams ?? {}) as Record<string, unknown>;
  const guided = ((biz.domainFocus ?? {}) as Record<string, unknown>).guided as Record<string, unknown> | undefined;
  const startAt = strOrNull(demand?.timeslot_start) ?? strOrNull(terms.startsAt) ?? strOrNull(biz.startsAt);
  const durationMinutes = (typeof terms.durationMinutes === "number" ? terms.durationMinutes : null) ?? (typeof biz.durationMinutes === "number" ? biz.durationMinutes : null);
  let endAt = strOrNull(demand?.timeslot_end);
  if (!endAt && startAt && durationMinutes != null && Number.isFinite(durationMinutes) && durationMinutes > 0) {
    const startMs = Date.parse(startAt);
    if (Number.isFinite(startMs)) endAt = new Date(startMs + durationMinutes * 60_000).toISOString();
  }
  const tabooSummary = strOrNull(terms.householdTaboos) ?? strOrNull(biz.householdTaboos) ?? strOrNull(guided?.home_rules) ?? strOrNull(terms.homeRules);
  const digitalId = await loadDigitalId(svc, contractId, c.provider_id, strOrNull(demand?.arrival_code));
  let preVisitConfirm: ReturnType<typeof latestConfirm> = null;
  try { preVisitConfirm = latestConfirm(await fetchConfirmRows(svc), contractId); } catch { preVisitConfirm = null; }
  return NextResponse.json({ ok: true, preVisitConfirm, digitalId, appointment: { startAt, endAt }, tabooSummary });
});

export const POST = withAuth(async (_req: Request, user, ...args: unknown[]) => {
  const { id: contractId } = await (args[0] as { params: Promise<{ id: string }> }).params;
  const svc = getServiceClient();
  const { contract: c, demand } = await loadContractDemand(svc, contractId);
  if (!c) return NextResponse.json({ error: "合同不存在", code: "NOT_FOUND" }, { status: 404 });
  if (user.id !== c.provider_id) return NextResponse.json({ error: "仅合同服务方可完成行前确认", code: "FORBIDDEN" }, { status: 403 });

  try {
    const rows = await fetchConfirmRows(svc);
    const mine = rows.find((r) => r.payload?.contract_id === contractId && r.payload?.confirmed_by === user.id);
    if (mine) return NextResponse.json({ ok: true, already: true, preVisitConfirm: latestConfirm(rows, contractId) });
  } catch { /* 幂等预查失败按新确认继续 */ }

  const nowIso = new Date().toISOString();
  const payload = { contract_id: contractId, demand_id: c.demand_id ?? strOrNull(demand?.id), confirmed_by: user.id, confirmed_at: nowIso, ack_boundaries: true };
  const hash = computeEvidenceHash(c.demand_id ?? contractId, "pre_visit_confirm", payload, "GENESIS", nowIso);
  const { error } = await (svc.from("evidence_log") as unknown as {
    insert: (row: Record<string, unknown>) => Promise<{ error: { message: string } | null }>;
  }).insert({ order_id: null, event_type: "pre_visit_confirm", payload, payload_ref: null, captured_by: user.id, hash, prev_hash: "GENESIS" });
  if (error) return NextResponse.json({ error: "行前确认落库失败，请稍后再试", code: "PREVISIT_WRITE_FAILED" }, { status: 500 });

  try { await notifyFamily(svc, c, demand, user.id); } catch { /* 通知失败不回滚确认留痕 */ }
  return NextResponse.json({ ok: true, preVisitConfirm: { confirmedAt: nowIso, ackBoundaries: true } });
});
