/** 4B 视角持久化考卷：?view= 解析与回写（保留其它参数）。 */
import { describe, it, expect } from "vitest";
import { applyViewToSearch, parseView } from "./view-url";

describe("parseView", () => {
  it("provider/demander 正确解析（带不带 ? 均可）", () => {
    expect(parseView("?view=provider")).toBe("provider");
    expect(parseView("view=demander")).toBe("demander");
    expect(parseView("?auth=open&view=provider&next=%2Fworkspace")).toBe("provider");
  });

  it("缺失/非法 → null", () => {
    expect(parseView("")).toBeNull();
    expect(parseView("?view=admin")).toBeNull();
    expect(parseView("?foo=bar")).toBeNull();
  });
});

describe("applyViewToSearch 双向同步", () => {
  it("空查询写入 view", () => {
    expect(applyViewToSearch("", "provider")).toBe("?view=provider");
  });

  it("保留 auth/next 等既有参数", () => {
    const out = applyViewToSearch("?auth=open&next=%2Fworkspace%2Fcontracts%2Fc1", "demander");
    const p = new URLSearchParams(out.slice(1));
    expect(p.get("view")).toBe("demander");
    expect(p.get("auth")).toBe("open");
    expect(p.get("next")).toBe("/workspace/contracts/c1");
  });

  it("往返一致：写后解析回原视角", () => {
    expect(parseView(applyViewToSearch("?view=demander", "provider"))).toBe("provider");
  });
});
