/**
 * 批20 家庭空间纯口径（Household plugin）：外挂在个人账户之上，个人独立工作流 100% 不受扰。
 * - 全家最多 5 人（角色 payer_admin 代付 / elder_member 长辈发单 / co_manager 共同管理）；
 * - 共享常备信息仅白名单键入 AI 安全上下文，敏感键（证件/卡号/密码/手机号）一律剥离；
 * - 家庭固定服务人员在大厅/周期单匹配时优先置顶（稳定排序键）。
 */
export const HOUSEHOLD_MAX_MEMBERS = 5;

export const HOUSEHOLD_ROLES = ["payer_admin", "elder_member", "co_manager"] as const;
export type HouseholdRole = (typeof HOUSEHOLD_ROLES)[number];

export function isHouseholdRole(v: unknown): v is HouseholdRole {
  return typeof v === "string" && (HOUSEHOLD_ROLES as readonly string[]).includes(v);
}

/** 满员判定：当前成员数 >= 上限即不可再加入（含邀请码与手机号邀请两路共用）。 */
export function canJoinHousehold(currentMemberCount: number): boolean {
  return Number.isFinite(currentMemberCount) && currentMemberCount < HOUSEHOLD_MAX_MEMBERS;
}

/** 邀请码形态：6–12 位大写字母数字（生成端保证唯一，校验端只做形态拦截）。 */
export function isValidInviteCodeFormat(code: unknown): boolean {
  return typeof code === "string" && /^[A-Z0-9]{6,12}$/.test(code.trim().toUpperCase());
}

/** 共享常备信息白名单键（地址/禁忌/养宠/维保备注）；其余键（含一切敏感键）剥离。 */
export const SHARED_ASSET_KEYS = ["address", "taboos", "pets", "maintenanceNotes", "homeNotes", "emergencyNote"] as const;
export type SharedAssetKey = (typeof SHARED_ASSET_KEYS)[number];

const SENSITIVE_KEY_HINTS = ["idcard", "id_card", "身份证", "password", "passwd", "bank", "cardno", "card_no", "银行卡", "phone", "手机", "token", "secret", "验证码"];

function isSensitiveKey(key: string): boolean {
  const k = key.toLowerCase();
  return SENSITIVE_KEY_HINTS.some((h) => k.includes(h));
}

/** 清洗共享资产：仅白名单字符串键、单值 ≤500 字、敏感键名整键丢弃。 */
export function sanitizeSharedAssets(input: unknown): Partial<Record<SharedAssetKey, string>> {
  const out: Partial<Record<SharedAssetKey, string>> = {};
  if (!input || typeof input !== "object") return out;
  const raw = input as Record<string, unknown>;
  for (const key of SHARED_ASSET_KEYS) {
    if (isSensitiveKey(key)) continue;
    const v = raw[key];
    if (typeof v === "string" && v.trim()) out[key] = v.trim().slice(0, 500);
  }
  return out;
}

const SHARED_ASSET_LABELS: Record<SharedAssetKey, string> = {
  address: "家庭地址",
  taboos: "禁忌与敏感事项",
  pets: "家中宠物",
  maintenanceNotes: "维保备注",
  homeNotes: "居家须知",
  emergencyNote: "紧急联系备注",
};

/** AI 安全上下文文本（仅白名单可读内容；无内容返空串，调用方按空跳过注入）。 */
export function buildSharedContextText(assets: Partial<Record<SharedAssetKey, string>> | null | undefined): string {
  if (!assets) return "";
  const lines: string[] = [];
  for (const key of SHARED_ASSET_KEYS) {
    const v = assets[key];
    if (typeof v === "string" && v.trim()) lines.push(`【家庭常备·${SHARED_ASSET_LABELS[key]}】${v.trim().slice(0, 500)}`);
  }
  return lines.join("\n");
}

export interface HouseholdMemberLite {
  user_id: string;
  member_role: string;
}

/** 长辈发单通知对象：全部 payer_admin（排除发起人本人）。 */
export function selectPayerAdminIds(members: HouseholdMemberLite[], actorId: string): string[] {
  return members.filter((m) => m.member_role === "payer_admin" && m.user_id !== actorId).map((m) => m.user_id);
}

/** 固定熟人优先排序：命中家庭固定名单者稳定置顶（组内相对顺序不变）。 */
export function sortByHouseholdFixed<T>(items: T[], fixedProviderIds: ReadonlySet<string>, getProviderId: (item: T) => string): T[] {
  const fixed: T[] = [];
  const rest: T[] = [];
  for (const item of items) {
    if (fixedProviderIds.has(getProviderId(item))) fixed.push(item);
    else rest.push(item);
  }
  return [...fixed, ...rest];
}
