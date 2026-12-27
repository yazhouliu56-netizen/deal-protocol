import { describe, expect, it } from "vitest";
import {
  buildSharedContextText,
  canJoinHousehold,
  HOUSEHOLD_MAX_MEMBERS,
  isValidInviteCodeFormat,
  sanitizeSharedAssets,
  selectPayerAdminIds,
  sortByHouseholdFixed,
} from "./core";

describe("批20 家庭空间纯口径", () => {
  it("全家最多 5 人：4 人可加、5 人满员", () => {
    expect(HOUSEHOLD_MAX_MEMBERS).toBe(5);
    expect(canJoinHousehold(4)).toBe(true);
    expect(canJoinHousehold(5)).toBe(false);
    expect(canJoinHousehold(0)).toBe(true);
  });

  it("邀请码形态：6–12 位大写字母数字", () => {
    expect(isValidInviteCodeFormat("AB12CD34")).toBe(true);
    expect(isValidInviteCodeFormat("ab12cd34")).toBe(true);
    expect(isValidInviteCodeFormat("AB-12")).toBe(false);
    expect(isValidInviteCodeFormat("")).toBe(false);
    expect(isValidInviteCodeFormat(123456)).toBe(false);
  });

  it("共享资产只留白名单键，敏感键整键剥离，单值截断 500 字", () => {
    const cleaned = sanitizeSharedAssets({
      address: " 幸福小区 3 栋 101 ",
      taboos: "忌油漆味",
      pets: "一只猫",
      password: "secret123",
      idCard: "110101199001011234",
      bankCard: "6222 ****",
      phone: "13800000000",
      unknownKey: "x",
    });
    expect(cleaned).toEqual({ address: "幸福小区 3 栋 101", taboos: "忌油漆味", pets: "一只猫" });
    const long = sanitizeSharedAssets({ homeNotes: "x".repeat(800) });
    expect(long.homeNotes).toHaveLength(500);
  });

  it("AI 安全上下文：仅白名单可读内容，空资产返空串", () => {
    expect(buildSharedContextText({})).toBe("");
    expect(buildSharedContextText(null)).toBe("");
    const text = buildSharedContextText({ address: "幸福小区", pets: "布偶猫" });
    expect(text).toContain("幸福小区");
    expect(text).toContain("布偶猫");
    expect(text).not.toContain("password");
  });

  it("长辈发单通知对象 = 全部 payer_admin 且排除发起人", () => {
    const members = [
      { user_id: "payer1", member_role: "payer_admin" },
      { user_id: "elder1", member_role: "elder_member" },
      { user_id: "payer2", member_role: "payer_admin" },
      { user_id: "co1", member_role: "co_manager" },
    ];
    expect(selectPayerAdminIds(members, "elder1")).toEqual(["payer1", "payer2"]);
    expect(selectPayerAdminIds(members, "payer1")).toEqual(["payer2"]);
  });

  it("固定熟人优先排序：命中者稳定置顶，组内顺序不变", () => {
    const items = [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }];
    const sorted = sortByHouseholdFixed(items, new Set(["c", "a"]), (i) => i.id);
    expect(sorted.map((i) => i.id)).toEqual(["a", "c", "b", "d"]);
    const none = sortByHouseholdFixed(items, new Set(), (i) => i.id);
    expect(none.map((i) => i.id)).toEqual(["a", "b", "c", "d"]);
  });
});
