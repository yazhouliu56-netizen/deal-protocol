/**
 * 统一角色解析（3A Task1 双身份纠偏）：
 *
 * - 规范词：demander（需求方）/ provider（供给方）/ admin（管理员，小写为库内规范）。
 * - 别名归一：customer/client/user → demander；大小写不敏感；自定义 token 小写保留。
 * - 数据来源多段兼容：顶层 role/roles（profiles 行）、user_metadata.role/roles
 *   （Supabase auth 用户对象，withAuth 注入的就是它——旧实现只看顶层字段，
 *   导致 /api/provider/* 对真实登录用户恒判无 PROVIDER 而大面积 403 自锁，H7）。
 * - 双身份默认：任意已识别用户天然同时具备 demander + provider 两个身份
 *   （"人-平台-人"随时切换）；admin 必须显式声明才具备，绝不默认放行。
 * - 'both' 展开为 demander+provider；demander 额外保留 legacy 'CUSTOMER' 别名
 *   供仍按大写 CUSTOMER 比对的旧代码路径兼容。
 */

export interface RoleLike {
  id?: unknown;
  role?: unknown;
  roles?: unknown;
  user_metadata?: { role?: unknown; roles?: unknown } | null;
}

const ROLE_ALIASES: Record<string, string> = {
  customer: "demander",
  client: "demander",
  user: "demander",
  demander: "demander",
  provider: "provider",
  admin: "admin",
  both: "both",
};

/** 单个角色值归一：非字符串 → null；别名映射后小写；未知 token 小写原样保留。 */
export function normalizeRoleToken(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim().toLowerCase();
  if (!t) return null;
  return ROLE_ALIASES[t] ?? t;
}

function parseRolesValue(v: unknown): unknown[] {
  if (Array.isArray(v)) return v;
  if (typeof v !== "string" || !v.trim()) return [];
  try {
    const parsed = JSON.parse(v) as unknown;
    if (Array.isArray(parsed)) return parsed;
    return [parsed];
  } catch {
    return v.split(",").map((s) => s.trim()).filter(Boolean);
  }
}

/** 解析用户全部规范角色（小写 canonical；demander 附带 legacy CUSTOMER 别名）。 */
export function getRoles(user: RoleLike | null | undefined): string[] {
  const set = new Set<string>();
  if (!user) return [];
  {
    const raw: unknown[] = [
      user.role,
      ...parseRolesValue(user.roles),
      user.user_metadata?.role,
      ...parseRolesValue(user.user_metadata?.roles),
    ];
    for (const r of raw) {
      const t = normalizeRoleToken(r);
      if (!t) continue;
      if (t === "both") {
        set.add("demander");
        set.add("provider");
      } else {
        set.add(t);
      }
    }
  }
  // 双身份默认：普通登录用户天然同时是需求方与供给方（admin 仍须显式）。
  set.add("demander");
  set.add("provider");
  if (set.has("demander")) set.add("CUSTOMER");
  return [...set];
}

export function hasRole(user: RoleLike | null | undefined, role: string): boolean {
  const wanted = normalizeRoleToken(role);
  if (!wanted) return false;
  const roles = getRoles(user);
  if (roles.includes(wanted)) return true;
  // legacy 大写别名互查（如 queried CUSTOMER / stored demander 已归一，此处兜底大写查询）
  return roles.some((r) => normalizeRoleToken(r) === wanted);
}

export function hasAnyRole(
  user: RoleLike | null | undefined,
  ...roles: string[]
): boolean {
  return roles.some((r) => hasRole(user, r));
}

/** 单值是否为管理员（大小写不敏感；对齐库内规范小写 'admin'，兼容历史大写行）。 */
export function isAdminRoleValue(v: unknown): boolean {
  return normalizeRoleToken(v) === "admin";
}

/**
 * profiles 行/会话用户是否为管理员（唯一权威判定，大小写不敏感）：
 * 顶层 role/roles 或 user_metadata.role/roles 任一含 admin 即为管理员。
 * 涵盖 profiles 行（role/roles 列）与 Supabase auth 用户对象（role 只在
 * user_metadata）两种来源，终结各路由自写 role==='admin'/'ADMIN' 的口径分裂。
 */
export function isAdminProfile(
  profile: RoleLike | null | undefined,
): boolean {
  if (!profile) return false;
  if (isAdminRoleValue(profile.role)) return true;
  if (parseRolesValue(profile.roles).some((r) => isAdminRoleValue(r))) return true;
  if (isAdminRoleValue(profile.user_metadata?.role)) return true;
  return parseRolesValue(profile.user_metadata?.roles).some((r) => isAdminRoleValue(r));
}
