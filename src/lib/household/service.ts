import { randomBytes } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { maskEvidencePii } from "@/base/ai/evidence-normalize";
import {
  canJoinHousehold,
  HOUSEHOLD_MAX_MEMBERS,
  isHouseholdRole,
  sanitizeSharedAssets,
  selectPayerAdminIds,
  SHARED_ASSET_KEYS,
  type HouseholdRole,
} from "./core";

type Svc = SupabaseClient;

export class HouseholdError extends Error {
  code: string;
  status: number;
  constructor(code: string, status: number, message: string) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

/** 邀请码：8 位无混淆字母数字（服务端生成，库内唯一索引兜底重生）。 */
export function generateInviteCode(): string {
  const bytes = randomBytes(8);
  let code = "";
  for (let i = 0; i < 8; i++) code += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  return code;
}

export interface HouseholdGroupRow {
  id: string;
  group_type: string;
  name: string;
  owner_user_id: string;
  invite_code: string;
  shared_assets: Record<string, unknown>;
  created_at?: string;
}

export interface HouseholdMemberRow {
  id: string;
  group_id: string;
  user_id: string;
  member_role: string;
  joined_at?: string;
}

async function loadGroup(svc: Svc, groupId: string): Promise<HouseholdGroupRow> {
  const { data } = await svc.from("account_groups").select("*").eq("id", groupId).maybeSingle();
  if (!data) throw new HouseholdError("HOUSEHOLD_NOT_FOUND", 404, "家庭不存在");
  return data as HouseholdGroupRow;
}

export async function onboardMemberOrThrow(client: Svc, groupId: string, userId: string): Promise<HouseholdMemberRow> {
  const { data } = await client.from("group_members").select("*").eq("group_id", groupId).eq("user_id", userId).maybeSingle();
  if (!data) throw new HouseholdError("HOUSEHOLD_NOT_MEMBER", 403, "你不是该家庭成员");
  return data as HouseholdMemberRow;
}

async function countMembers(svc: Svc, groupId: string): Promise<number> {
  const { count } = await svc.from("group_members").select("id", { count: "exact", head: true }).eq("group_id", groupId);
  return count ?? 0;
}

/** 建家庭：创建者自动以 payer_admin 入组；邀请码碰撞自动重生。 */
export async function createHousehold(svc: Svc, ownerId: string, opts?: { name?: string }): Promise<HouseholdGroupRow> {
  const name = typeof opts?.name === "string" ? opts.name.trim().slice(0, 60) : "";
  let lastErr: unknown = null;
  for (let attempt = 0; attempt < 5; attempt++) {
    const inviteCode = generateInviteCode();
    const { data, error } = await svc
      .from("account_groups")
      .insert({ name, owner_user_id: ownerId, invite_code: inviteCode, shared_assets: {} })
      .select("*")
      .single();
    if (!error && data) {
      const group = data as HouseholdGroupRow;
      const { error: mErr } = await svc.from("group_members").insert({ group_id: group.id, user_id: ownerId, member_role: "payer_admin" });
      if (mErr) throw new HouseholdError("HOUSEHOLD_CREATE_FAILED", 500, "家庭成员初始化失败");
      return group;
    }
    lastErr = error;
    if (!String(error?.message ?? "").includes("invite_code")) break;
  }
  throw new HouseholdError("HOUSEHOLD_CREATE_FAILED", 500, lastErr instanceof Error ? lastErr.message : "创建家庭失败");
}

export async function listMyHouseholds(svc: Svc, userId: string): Promise<Array<{ group: HouseholdGroupRow; myRole: string | null; memberCount: number }>> {
  const { data: mine } = await svc.from("group_members").select("group_id, member_role").eq("user_id", userId);
  const rows = (mine ?? []) as Array<{ group_id: string; member_role: string }>;
  const out: Array<{ group: HouseholdGroupRow; myRole: string | null; memberCount: number }> = [];
  for (const r of rows) {
    try {
      const group = await loadGroup(svc, r.group_id);
      out.push({ group, myRole: r.member_role, memberCount: await countMembers(svc, group.id) });
    } catch { /* 已删家庭跳过 */ }
  }
  // 我是户主但不在成员表（历史数据兜底）。
  const { data: owned } = await svc.from("account_groups").select("*").eq("owner_user_id", userId);
  for (const g of (owned ?? []) as HouseholdGroupRow[]) {
    if (!out.some((o) => o.group.id === g.id)) out.push({ group: g, myRole: "payer_admin", memberCount: await countMembers(svc, g.id) });
  }
  return out;
}

export async function listMembers(svc: Svc, groupId: string, requesterId: string): Promise<HouseholdMemberRow[]> {
  await loadGroup(svc, groupId);
  await onboardMemberOrThrow(svc, groupId, requesterId).catch(async (e) => {
    const g = await loadGroup(svc, groupId);
    if (g.owner_user_id !== requesterId) throw e;
  });
  const { data } = await svc.from("group_members").select("*").eq("group_id", groupId).order("joined_at", { ascending: true });
  return (data ?? []) as HouseholdMemberRow[];
}

function mapFullError(error: { code?: string; message?: string } | null | undefined): HouseholdError {
  if (error && (error.code === "23514" || String(error.message ?? "").includes("HOUSEHOLD_MEMBER_LIMIT"))) {
    return new HouseholdError("HOUSEHOLD_FULL", 409, `家庭最多 ${HOUSEHOLD_MAX_MEMBERS} 人，已满员`);
  }
  return new HouseholdError("HOUSEHOLD_JOIN_FAILED", 500, "加入家庭失败");
}

/** 邀请码自助加入（5 人上限，库触发器硬闸兜底并发）。 */
export async function joinHouseholdByInviteCode(
  svc: Svc,
  userId: string,
  inviteCode: string,
  role: HouseholdRole = "elder_member",
): Promise<{ group: HouseholdGroupRow; member: HouseholdMemberRow; alreadyMember: boolean }> {
  if (!isHouseholdRole(role)) throw new HouseholdError("HOUSEHOLD_ROLE_INVALID", 400, "家庭角色不合法");
  const code = String(inviteCode ?? "").trim().toUpperCase();
  if (!code) throw new HouseholdError("HOUSEHOLD_CODE_REQUIRED", 400, "请填写家庭邀请码");
  const { data: groupRow } = await svc.from("account_groups").select("*").eq("invite_code", code).maybeSingle();
  if (!groupRow) throw new HouseholdError("HOUSEHOLD_CODE_INVALID", 404, "邀请码不正确");
  const group = groupRow as HouseholdGroupRow;
  const { data: existing } = await svc.from("group_members").select("*").eq("group_id", group.id).eq("user_id", userId).maybeSingle();
  if (existing) return { group, member: existing as HouseholdMemberRow, alreadyMember: true };
  if (!canJoinHousehold(await countMembers(svc, group.id))) {
    throw new HouseholdError("HOUSEHOLD_FULL", 409, `家庭最多 ${HOUSEHOLD_MAX_MEMBERS} 人，已满员`);
  }
  const { data: inserted, error } = await svc
    .from("group_members")
    .insert({ group_id: group.id, user_id: userId, member_role: role })
    .select("*")
    .single();
  if (error || !inserted) throw mapFullError(error);
  return { group, member: inserted as HouseholdMemberRow, alreadyMember: false };
}

/**
 * 手机号邀请：户主/共同管理者按手机号查人并直接入组（家庭场景小信任圈；入组后即发站内通知，
 * 被邀人可经 /api/household/members 自行退出）。手机号仅服务端解析，不回显完整号码。
 */
export async function inviteByPhone(
  svc: Svc,
  groupId: string,
  inviterId: string,
  phone: string,
  role: HouseholdRole = "elder_member",
): Promise<{ userId: string; alreadyMember: boolean }> {
  if (!isHouseholdRole(role)) throw new HouseholdError("HOUSEHOLD_ROLE_INVALID", 400, "家庭角色不合法");
  const group = await loadGroup(svc, groupId);
  const inviter = await onboardMemberOrThrow(svc, groupId, inviterId).catch(async (e) => {
    if (group.owner_user_id === inviterId) return { member_role: "payer_admin" } as HouseholdMemberRow;
    throw e;
  });
  if (inviter.member_role !== "payer_admin" && inviter.member_role !== "co_manager") {
    throw new HouseholdError("HOUSEHOLD_INVITE_FORBIDDEN", 403, "仅代付管理员或共同管理员可按手机号邀请成员");
  }
  const cleanPhone = String(phone ?? "").trim();
  if (!cleanPhone) throw new HouseholdError("HOUSEHOLD_PHONE_REQUIRED", 400, "请填写受邀成员手机号");
  const { data: target } = await svc.from("profiles").select("id").eq("phone", cleanPhone).maybeSingle();
  const targetId = (target as { id?: string } | null)?.id;
  if (!targetId) throw new HouseholdError("HOUSEHOLD_PHONE_NOT_FOUND", 404, "未找到该手机号注册的用户");
  const { data: existing } = await svc.from("group_members").select("id").eq("group_id", groupId).eq("user_id", targetId).maybeSingle();
  if (existing) return { userId: targetId, alreadyMember: true };
  if (!canJoinHousehold(await countMembers(svc, groupId))) {
    throw new HouseholdError("HOUSEHOLD_FULL", 409, `家庭最多 ${HOUSEHOLD_MAX_MEMBERS} 人，已满员`);
  }
  const { error } = await svc.from("group_members").insert({ group_id: groupId, user_id: targetId, member_role: role });
  if (error) throw mapFullError(error);
  await svc.from("notifications").insert({
    user_id: targetId,
    title: "🏠 你已被邀请加入家庭",
    content: `家庭「${group.name || "我的家庭"}」已将你加入为${role === "elder_member" ? "长辈成员" : role === "co_manager" ? "共同管理员" : "代付管理员"}，可在家庭空间查看。`,
    type: "order",
    metadata: { category: "order", household: true, groupId },
  }).then(() => {}, () => {});
  return { userId: targetId, alreadyMember: false };
}

/** 离开家庭（户主不可直接离开，须转让——本批先行拦截）。 */
export async function leaveHousehold(svc: Svc, groupId: string, userId: string): Promise<void> {
  const group = await loadGroup(svc, groupId);
  if (group.owner_user_id === userId) throw new HouseholdError("HOUSEHOLD_OWNER_CANNOT_LEAVE", 400, "户主不可直接离开家庭，请先转让户主");
  const { error } = await svc.from("group_members").delete().eq("group_id", groupId).eq("user_id", userId);
  if (error) throw new HouseholdError("HOUSEHOLD_LEAVE_FAILED", 500, "退出家庭失败");
}

async function assertHouseholdAdmin(svc: Svc, group: HouseholdGroupRow, actorId: string): Promise<void> {
  if (group.owner_user_id === actorId) return;
  const { data } = await svc.from("group_members").select("member_role").eq("group_id", group.id).eq("user_id", actorId).maybeSingle();
  if ((data as { member_role?: string } | null)?.member_role !== "payer_admin") {
    throw new HouseholdError("HOUSEHOLD_ADMIN_REQUIRED", 403, "仅代付管理员可调整成员角色或移除成员");
  }
}

/** 调整成员角色（户主代付/长辈成员/协同人）：仅代付管理员；户主本人角色不可改。 */
export async function updateMemberRole(
  svc: Svc,
  groupId: string,
  actorId: string,
  targetUserId: string,
  role: HouseholdRole,
): Promise<HouseholdMemberRow> {
  if (!isHouseholdRole(role)) throw new HouseholdError("HOUSEHOLD_ROLE_INVALID", 400, "家庭角色不合法");
  const group = await loadGroup(svc, groupId);
  await assertHouseholdAdmin(svc, group, actorId);
  if (group.owner_user_id === targetUserId) throw new HouseholdError("HOUSEHOLD_OWNER_ROLE_LOCKED", 400, "户主角色不可调整");
  const { data, error } = await svc
    .from("group_members")
    .update({ member_role: role })
    .eq("group_id", groupId)
    .eq("user_id", targetUserId)
    .select("*")
    .maybeSingle();
  if (error || !data) throw new HouseholdError("HOUSEHOLD_ROLE_UPDATE_FAILED", 404, "成员不存在或角色调整失败");
  return data as HouseholdMemberRow;
}

/** 移除成员（代付管理员操作；不可移除户主）。 */
export async function removeMember(svc: Svc, groupId: string, actorId: string, targetUserId: string): Promise<void> {
  const group = await loadGroup(svc, groupId);
  await assertHouseholdAdmin(svc, group, actorId);
  if (group.owner_user_id === targetUserId) throw new HouseholdError("HOUSEHOLD_OWNER_CANNOT_REMOVE", 400, "户主不可被移除");
  const { error } = await svc.from("group_members").delete().eq("group_id", groupId).eq("user_id", targetUserId);
  if (error) throw new HouseholdError("HOUSEHOLD_REMOVE_FAILED", 500, "移除成员失败");
}

/** 共享常备信息：成员可更新；白名单清洗后与存量合并（空串 = 删除该键）。 */
export async function updateSharedAssets(
  svc: Svc,
  groupId: string,
  userId: string,
  assets: unknown,
): Promise<Record<string, string>> {
  const group = await loadGroup(svc, groupId);
  let isMember = group.owner_user_id === userId;
  if (!isMember) {
    const { data } = await svc.from("group_members").select("id").eq("group_id", groupId).eq("user_id", userId).maybeSingle();
    isMember = !!data;
  }
  if (!isMember) throw new HouseholdError("HOUSEHOLD_NOT_MEMBER", 403, "仅家庭成员可更新共享信息");
  const sanitized = sanitizeSharedAssets(assets);
  const current = (group.shared_assets ?? {}) as Record<string, unknown>;
  const next: Record<string, unknown> = { ...current };
  const raw = (assets && typeof assets === "object" ? assets : {}) as Record<string, unknown>;
  for (const key of SHARED_ASSET_KEYS) {
    if (key in raw) {
      if (sanitized[key]) next[key] = sanitized[key];
      else delete next[key];
    }
  }
  const { data: updated, error } = await svc
    .from("account_groups")
    .update({ shared_assets: next, updated_at: new Date().toISOString() })
    .eq("id", groupId)
    .select("shared_assets")
    .single();
  if (error || !updated) throw new HouseholdError("HOUSEHOLD_SHARED_UPDATE_FAILED", 500, "共享信息更新失败");
  return ((updated as { shared_assets?: Record<string, string> }).shared_assets ?? {}) as Record<string, string>;
}

export async function listFixedProviders(svc: Svc, groupId: string, requesterId: string): Promise<Array<Record<string, unknown>>> {
  await loadGroup(svc, groupId);
  await onboardMemberOrThrow(svc, groupId, requesterId).catch(async (e) => {
    const g = await loadGroup(svc, groupId);
    if (g.owner_user_id !== requesterId) throw e;
  });
  const { data } = await svc
    .from("household_fixed_providers")
    .select("*")
    .eq("group_id", groupId)
    .order("priority_rank", { ascending: false })
    .order("created_at", { ascending: true });
  return (data ?? []) as Array<Record<string, unknown>>;
}

export async function addFixedProvider(
  svc: Svc,
  groupId: string,
  userId: string,
  providerId: string,
  opts?: { note?: string; isPriority?: boolean },
): Promise<Record<string, unknown>> {
  await loadGroup(svc, groupId);
  await onboardMemberOrThrow(svc, groupId, userId).catch(async (e) => {
    const g = await loadGroup(svc, groupId);
    if (g.owner_user_id !== userId) throw e;
  });
  const { data: prof } = await svc.from("profiles").select("id").eq("id", providerId).maybeSingle();
  if (!prof) throw new HouseholdError("PROVIDER_NOT_FOUND", 404, "服务人员不存在");
  const { data, error } = await svc
    .from("household_fixed_providers")
    .upsert(
      {
        group_id: groupId,
        provider_id: providerId,
        added_by: userId,
        note: typeof opts?.note === "string" ? opts.note.trim().slice(0, 200) : "",
        is_priority: opts?.isPriority === true,
      },
      { onConflict: "group_id,provider_id" },
    )
    .select("*")
    .single();
  if (error || !data) throw new HouseholdError("FIXED_PROVIDER_ADD_FAILED", 500, "固定服务人员添加失败");
  return data as Record<string, unknown>;
}

export async function removeFixedProvider(svc: Svc, groupId: string, userId: string, providerId: string): Promise<void> {
  await onboardMemberOrThrow(svc, groupId, userId).catch(async (e) => {
    const g = await loadGroup(svc, groupId);
    if (g.owner_user_id !== userId) throw e;
  });
  const { error } = await svc.from("household_fixed_providers").delete().eq("group_id", groupId).eq("provider_id", providerId);
  if (error) throw new HouseholdError("FIXED_PROVIDER_REMOVE_FAILED", 500, "固定服务人员移除失败");
}

/** 第2A刀：家庭共享禁忌脱敏分段（白名单清洗 → PII 掩码 → 按「；」/换行分段，每段 ≤180 字）。 */
function splitMaskedTaboos(raw: unknown): string[] {
  const cleaned = sanitizeSharedAssets({ taboos: raw }).taboos ?? "";
  if (!cleaned) return [];
  return maskEvidencePii(cleaned).split(/[；;\n]/).map((s) => s.trim().slice(0, 180)).filter(Boolean);
}

/** 第2A刀：读取单个家庭的脱敏禁忌（家庭缺席/无禁忌回落空数组，绝不抛给发单与大厅主流程）。 */
export async function getMaskedHouseholdTaboos(svc: Svc, groupId: string): Promise<string[]> {
  if (!groupId) return [];
  try {
    const group = await loadGroup(svc, groupId);
    return splitMaskedTaboos((group.shared_assets as Record<string, unknown> | undefined)?.taboos);
  } catch {
    return [];
  }
}

/** 第2A刀：批量读取多个家庭的脱敏禁忌（单次 .in 查询，供大厅按页批量透出）。 */
export async function getMaskedHouseholdTaboosMap(svc: Svc, groupIds: readonly string[]): Promise<Map<string, string[]>> {
  const map = new Map<string, string[]>();
  const ids = [...new Set(groupIds.filter(Boolean))];
  for (const id of ids) map.set(id, []);
  if (ids.length === 0) return map;
  try {
    const { data } = await svc.from("account_groups").select("id, shared_assets").in("id", ids);
    for (const row of (data ?? []) as Array<{ id?: unknown; shared_assets?: Record<string, unknown> }>) {
      if (row.id) map.set(String(row.id), splitMaskedTaboos(row.shared_assets?.taboos));
    }
  } catch { /* 家庭表缺席按无禁忌回落 */ }
  return map;
}

/** 家庭固定服务人员集合（大厅/周期单匹配优先置顶的数据源）。 */
export async function getFixedProviderIds(svc: Svc, groupId: string): Promise<Set<string>> {
  try {
    const { data } = await svc.from("household_fixed_providers").select("provider_id").eq("group_id", groupId);
    return new Set(((data ?? []) as Array<{ provider_id?: string }>).map((r) => r.provider_id).filter((v): v is string => typeof v === "string"));
  } catch {
    return new Set();
  }
}

/** 长辈发单后通知代付管理员（best-effort；失败不阻断发单结论）。 */
export async function notifyHouseholdOrderCreated(
  svc: Svc,
  input: { accountGroupId: string; actorId: string; demandId?: string | null; title?: string | null },
): Promise<number> {
  try {
    const { data } = await svc.from("group_members").select("user_id, member_role").eq("group_id", input.accountGroupId);
    const members = (data ?? []) as Array<{ user_id: string; member_role: string }>;
    const targets = selectPayerAdminIds(members, input.actorId);
    if (targets.length === 0) return 0;
    await svc.from("notifications").insert(
      targets.map((uid) => ({
        user_id: uid,
        title: "🏠 家庭订单待代付确认",
        content: `家人刚发布了一笔家庭订单${input.title ? `「${String(input.title).slice(0, 40)}」` : ""}，接单后可在家庭订单中一键代付。`,
        type: "order",
        ...(input.demandId ? { link_url: `/workspace/demands/${input.demandId}` } : {}),
        metadata: { category: "order", household: true, groupId: input.accountGroupId, demandId: input.demandId ?? null },
      })),
    );
    return targets.length;
  } catch {
    return 0;
  }
}
