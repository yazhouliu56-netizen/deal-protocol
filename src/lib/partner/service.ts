import { randomBytes } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  CULTIVATION_DAYS_DEFAULT,
  CULTIVATION_MAX_ORDERS_DEFAULT,
  isPartnerOrgType,
  normalizeCapabilities,
  PROMO_FEE_PCT_DEFAULT,
  validateSplitPct,
  type PartnerOrgType,
} from "./core";

type Svc = SupabaseClient;

export class PartnerError extends Error {
  code: string;
  status: number;
  constructor(code: string, status: number, message: string) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

/** 推广码：8 位无混淆字母数字（库内唯一索引兜底重生）。 */
export function generatePromoCode(): string {
  const bytes = randomBytes(8);
  let code = "";
  for (let i = 0; i < 8; i++) code += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  return code;
}

export interface PartnerOrgRow {
  id: string;
  name: string;
  org_type: string;
  owner_user_id: string;
  capabilities: string[];
  split_rule: Record<string, unknown>;
  promo_code: string;
  status: string;
  cultivation_days: number;
  cultivation_max_orders: number;
  promo_fee_pct: number;
  created_at?: string;
}

export interface PartnerMemberRow {
  id: string;
  org_id: string;
  user_id: string;
  role: string;
  agreed_split_pct: number | null;
  agreed_at: string | null;
  left_at: string | null;
  created_at?: string;
}

export async function loadOrganization(svc: Svc, orgId: string): Promise<PartnerOrgRow> {
  const { data } = await svc.from("partner_organizations").select("*").eq("id", orgId).maybeSingle();
  if (!data) throw new PartnerError("PARTNER_ORG_NOT_FOUND", 404, "合作组织不存在");
  return data as PartnerOrgRow;
}

export async function findOrgByPromoCode(svc: Svc, promoCode: string): Promise<PartnerOrgRow | null> {
  const code = String(promoCode ?? "").trim().toUpperCase();
  if (!code) return null;
  const { data } = await svc.from("partner_organizations").select("*").eq("promo_code", code).maybeSingle();
  return (data as PartnerOrgRow | null) ?? null;
}

export async function getActivePartnerMember(svc: Svc, orgId: string, userId: string): Promise<PartnerMemberRow | null> {
  try {
    const { data } = await svc
      .from("partner_members")
      .select("*")
      .eq("org_id", orgId)
      .eq("user_id", userId)
      .is("left_at", null)
      .maybeSingle();
    return (data as PartnerMemberRow | null) ?? null;
  } catch {
    return null;
  }
}

/** 自主建组织：类型/能力白名单校验；组织主自动以 leader 入册；推广码唯一。 */
export async function createOrganization(
  svc: Svc,
  ownerId: string,
  input: { name: string; orgType: PartnerOrgType; capabilities: unknown; splitRule?: Record<string, unknown> | null },
): Promise<PartnerOrgRow> {
  if (!isPartnerOrgType(input.orgType)) throw new PartnerError("PARTNER_ORG_TYPE_INVALID", 400, "组织类型不合法");
  const capabilities = normalizeCapabilities(input.capabilities);
  if (capabilities.length === 0) throw new PartnerError("PARTNER_CAPABILITY_REQUIRED", 400, "请至少勾选一项能力（获客推广 / 供给团队管理）");
  const name = String(input.name ?? "").trim().slice(0, 60);
  if (!name) throw new PartnerError("PARTNER_NAME_REQUIRED", 400, "请填写组织名称");
  let lastErr: unknown = null;
  for (let attempt = 0; attempt < 5; attempt++) {
    const { data, error } = await svc
      .from("partner_organizations")
      .insert({
        name,
        org_type: input.orgType,
        owner_user_id: ownerId,
        capabilities,
        split_rule: input.splitRule && typeof input.splitRule === "object" ? input.splitRule : {},
        promo_code: generatePromoCode(),
        status: "active",
        cultivation_days: CULTIVATION_DAYS_DEFAULT,
        cultivation_max_orders: CULTIVATION_MAX_ORDERS_DEFAULT,
        promo_fee_pct: PROMO_FEE_PCT_DEFAULT,
      })
      .select("*")
      .single();
    if (!error && data) {
      const org = data as PartnerOrgRow;
      await svc.from("partner_members").insert({ org_id: org.id, user_id: ownerId, role: "leader", agreed_split_pct: null });
      return org;
    }
    lastErr = error;
    if (!String(error?.message ?? "").includes("promo_code")) break;
  }
  throw new PartnerError("PARTNER_CREATE_FAILED", 500, lastErr instanceof Error ? lastErr.message : "创建合作组织失败");
}

/**
 * 扫推广码入团（新人经推广码注册后绑定组织；只得非现金安心升级礼，不发可套现券——礼遇在结算侧屏蔽自撮合）。
 * 退团后重入：复活原行并重置电子签约（须重新确认比例）。
 */
export async function joinOrganizationByPromoCode(
  svc: Svc,
  userId: string,
  promoCode: string,
): Promise<{ org: PartnerOrgRow; role: string; alreadyMember: boolean }> {
  const org = await findOrgByPromoCode(svc, promoCode);
  if (!org) throw new PartnerError("PARTNER_PROMO_INVALID", 404, "推广码不正确");
  if (org.status !== "active") throw new PartnerError("PARTNER_ORG_INACTIVE", 409, "该合作组织暂不可加入");
  if (org.owner_user_id === userId) return { org, role: "leader", alreadyMember: true };
  const active = await getActivePartnerMember(svc, org.id, userId);
  if (active) return { org, role: active.role, alreadyMember: true };
  const { data: leftRow } = await svc
    .from("partner_members")
    .select("id")
    .eq("org_id", org.id)
    .eq("user_id", userId)
    .not("left_at", "is", null)
    .maybeSingle();
  if (leftRow) {
    const { error } = await svc
      .from("partner_members")
      .update({ left_at: null, agreed_split_pct: null, agreed_at: null })
      .eq("id", (leftRow as { id: string }).id);
    if (error) throw new PartnerError("PARTNER_JOIN_FAILED", 500, "加入合作组织失败");
    return { org, role: "member", alreadyMember: false };
  }
  const { error } = await svc.from("partner_members").insert({ org_id: org.id, user_id: userId, role: "member", agreed_split_pct: null });
  if (error) throw new PartnerError("PARTNER_JOIN_FAILED", 500, "加入合作组织失败");
  return { org, role: "member", alreadyMember: false };
}

/** 电子签约确认内部分配比例（队员本人确认；≤15% 硬闸，留 agreed_at 时间戳）。 */
export async function agreeSplit(
  svc: Svc,
  orgId: string,
  userId: string,
  pct: unknown,
): Promise<{ agreedSplitPct: number; agreedAt: string }> {
  const check = validateSplitPct(pct);
  if (!check.ok) throw new PartnerError("PARTNER_SPLIT_INVALID", 400, check.reason);
  const org = await loadOrganization(svc, orgId);
  if (org.owner_user_id === userId) throw new PartnerError("PARTNER_SPLIT_OWNER_FORBIDDEN", 400, "团队长无需确认自身比例，队员确认其被分比例");
  const member = await getActivePartnerMember(svc, orgId, userId);
  if (!member) throw new PartnerError("PARTNER_NOT_MEMBER", 403, "仅组织活跃成员可确认分配比例");
  const agreedAt = new Date().toISOString();
  const { error } = await svc
    .from("partner_members")
    .update({ agreed_split_pct: check.pct, agreed_at: agreedAt })
    .eq("id", member.id)
    .is("left_at", null);
  if (error) throw new PartnerError("PARTNER_SPLIT_FAILED", 500, "分配比例确认失败");
  return { agreedSplitPct: check.pct, agreedAt };
}

/** 队员随时退出团队恢复单体接单（置 left_at；结算拆账自此跳过）。 */
export async function leaveOrganization(svc: Svc, orgId: string, userId: string): Promise<void> {
  const org = await loadOrganization(svc, orgId);
  if (org.owner_user_id === userId) throw new PartnerError("PARTNER_OWNER_CANNOT_LEAVE", 400, "组织主请先关闭组织再退出");
  const member = await getActivePartnerMember(svc, orgId, userId);
  if (!member) throw new PartnerError("PARTNER_NOT_MEMBER", 404, "你不是该组织活跃成员");
  const { error } = await svc.from("partner_members").update({ left_at: new Date().toISOString() }).eq("id", member.id);
  if (error) throw new PartnerError("PARTNER_LEAVE_FAILED", 500, "退出合作组织失败");
}

export async function listMyPartnerOrgs(
  svc: Svc,
  userId: string,
): Promise<Array<{ org: PartnerOrgRow; myRole: string; agreedSplitPct: number | null }>> {
  const out: Array<{ org: PartnerOrgRow; myRole: string; agreedSplitPct: number | null }> = [];
  const { data: owned } = await svc.from("partner_organizations").select("*").eq("owner_user_id", userId);
  for (const org of (owned ?? []) as PartnerOrgRow[]) {
    out.push({ org, myRole: "leader", agreedSplitPct: null });
  }
  const { data: memberships } = await svc
    .from("partner_members")
    .select("*")
    .eq("user_id", userId)
    .is("left_at", null);
  for (const m of (memberships ?? []) as PartnerMemberRow[]) {
    if (out.some((o) => o.org.id === m.org_id)) continue;
    try {
      const org = await loadOrganization(svc, m.org_id);
      out.push({ org, myRole: m.role, agreedSplitPct: m.agreed_split_pct });
    } catch { /* 已删组织跳过 */ }
  }
  return out;
}

export async function listOrgMembers(svc: Svc, orgId: string, requesterId: string): Promise<PartnerMemberRow[]> {
  const org = await loadOrganization(svc, orgId);
  if (org.owner_user_id !== requesterId && !(await getActivePartnerMember(svc, orgId, requesterId))) {
    throw new PartnerError("PARTNER_FORBIDDEN", 403, "仅组织成员可查看成员名单");
  }
  const { data } = await svc.from("partner_members").select("*").eq("org_id", orgId).is("left_at", null).order("created_at", { ascending: true });
  return (data ?? []) as PartnerMemberRow[];
}

/** 服务方当前活跃所属组织（建约归因/结算拆账解析；组织须 active）。 */
export async function resolveOrgIdForProvider(svc: Svc, providerId: string): Promise<string | null> {
  try {
    const { data } = await svc
      .from("partner_members")
      .select("org_id, created_at")
      .eq("user_id", providerId)
      .is("left_at", null)
      .order("created_at", { ascending: false })
      .limit(1);
    const orgId = ((data ?? []) as Array<{ org_id?: string }>)[0]?.org_id;
    if (!orgId) return null;
    const org = await loadOrganization(svc, orgId).catch(() => null);
    return org && org.status === "active" ? orgId : null;
  } catch {
    return null;
  }
}

/** 某用户当前有效组织集合（自撮合防刷解析：自有组织 + 活跃成员组织）。 */
export async function resolveOrgIdsForUser(svc: Svc, userId: string): Promise<string[]> {
  const ids = new Set<string>();
  try {
    const { data: owned } = await svc.from("partner_organizations").select("id").eq("owner_user_id", userId);
    for (const r of (owned ?? []) as Array<{ id?: string }>) if (r.id) ids.add(r.id);
    const { data: memberships } = await svc.from("partner_members").select("org_id").eq("user_id", userId).is("left_at", null);
    for (const r of (memberships ?? []) as Array<{ org_id?: string }>) if (r.org_id) ids.add(r.org_id);
  } catch {
    /* 组织表缺席按无组织 */
  }
  return [...ids];
}
