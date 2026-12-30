/**
 * 3A Task1 双身份与大小写纠偏考卷：
 * - Supabase auth 用户（role 只在 user_metadata）：provider 不再被误判无权（H7 自锁修复）
 * - 普通登录用户天然双身份；admin 必须显式声明（大小写不敏感，H6）
 * - 别名归一：CUSTOMER↔demander 互通；both 展开双身份
 */
import { describe, it, expect } from "vitest";
import {
  getRoles,
  hasRole,
  hasAnyRole,
  isAdminRoleValue,
  isAdminProfile,
} from "./role";

describe("getRoles 双身份默认（H7）", () => {
  it("Supabase auth 用户（role 仅在 user_metadata.provider）→ 具备 PROVIDER", () => {
    const authUser = { id: "u1", user_metadata: { role: "provider" } };
    expect(hasAnyRole(authUser, "PROVIDER")).toBe(true);
    expect(hasAnyRole(authUser, "provider")).toBe(true);
    expect(hasRole(authUser, "CUSTOMER")).toBe(true); // 双身份含需求方
  });

  it("无任何角色字段的已登录用户 → 天然双身份，但绝不默认 admin", () => {
    const u = { id: "u2" };
    expect(hasAnyRole(u, "PROVIDER")).toBe(true);
    expect(hasAnyRole(u, "CUSTOMER")).toBe(true);
    expect(hasAnyRole(u, "ADMIN")).toBe(false);
    expect(isAdminProfile(u)).toBe(false);
  });

  it("null/undefined 用户 → 无任何角色（不放行）", () => {
    expect(getRoles(null)).toEqual([]);
    expect(hasAnyRole(null, "PROVIDER")).toBe(false);
  });

  it("both → 展开 demander+provider", () => {
    const roles = getRoles({ role: "both" });
    expect(roles).toContain("demander");
    expect(roles).toContain("provider");
  });

  it("CUSTOMER 查询与 demander 声明互通（双向别名）", () => {
    expect(hasRole({ role: "demander" }, "CUSTOMER")).toBe(true);
    expect(hasRole({ role: "customer" }, "demander")).toBe(true);
    expect(hasRole({ roles: '["CUSTOMER"]' }, "demander")).toBe(true);
  });
});

describe("管理员大小写统一（H6）", () => {
  it("库内规范小写 admin 放行", () => {
    expect(isAdminProfile({ role: "admin" })).toBe(true);
    expect(isAdminProfile({ role: "ADMIN" })).toBe(true); // 历史大写行兼容
    expect(isAdminRoleValue("admin")).toBe(true);
    expect(isAdminRoleValue("Admin")).toBe(true);
  });

  it("roles JSON 含 admin（大小写混写）放行", () => {
    expect(isAdminProfile({ roles: '["ADMIN","PROVIDER"]' })).toBe(true);
    expect(isAdminProfile({ role: "provider", roles: '["Admin"]' })).toBe(true);
  });

  it("Supabase auth 用户（admin 只在 user_metadata）放行——resilience 等会话口径", () => {
    expect(isAdminProfile({ user_metadata: { role: "ADMIN" } })).toBe(true);
    expect(isAdminProfile({ user_metadata: { roles: '["admin","provider"]' } })).toBe(true);
    expect(isAdminProfile({ user_metadata: { role: "provider" } })).toBe(false);
  });

  it("普通 provider/demander 绝不误判管理员", () => {
    expect(isAdminProfile({ role: "provider" })).toBe(false);
    expect(isAdminProfile({ role: "demander", roles: '["CUSTOMER"]' })).toBe(false);
    expect(isAdminProfile(null)).toBe(false);
  });
});
