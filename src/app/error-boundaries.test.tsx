// @vitest-environment jsdom
/** 错误页大白话考卷：主视图不直吐英文原文/digest，原文只进 TraceCodePanel 折叠区；chunk 类错误给更新提示。 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import RootError from "./error";
import AdminError from "./admin/error";

const mounted: Array<{ root: ReturnType<typeof createRoot>; container: HTMLDivElement }> = [];
function mount(el: React.ReactElement) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => { root.render(el); });
  mounted.push({ root, container });
  return container;
}

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true })));
});
afterEach(() => {
  for (const m of mounted.splice(0)) {
    act(() => m.root.unmount());
    m.container.remove();
  }
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("错误边界大白话主视图", () => {
  it("根边界：英文 factory 原文与 digest 只在折叠详情，主视图为更新提示", () => {
    const err = Object.assign(new Error("Module factory is not available because of an HMR update"), { digest: "d9f8e7d6" });
    const c = mount(<RootError error={err} unstable_retry={() => {}} />);
    const subtitle = [...c.querySelectorAll("p")].map((p) => p.textContent ?? "").find((t) => t.includes("请点击下方按钮"));
    expect(subtitle).toContain("页面刚刚完成更新或资源版本较旧，请点击下方按钮清除旧缓存后重试");
    const details = c.querySelector("[data-testid='trace-code-details']");
    expect(details?.textContent).toContain("Module factory is not available");
    expect(details?.textContent).toContain("digest: d9f8e7d6");
    // 主视图层面（折叠区之外）不得直吐原文：全文仅 details 一处含英文原文
    const outside = (c.textContent ?? "").replace(details?.textContent ?? "", "");
    expect(outside).not.toContain("Module factory");
    expect(outside).not.toContain("digest:");
    expect(c.querySelector("[data-testid='trace-code-clear-cache']")).not.toBeNull();
  });

  it("根边界：普通错误主视图固定中文兜底（不透传 message 原文）", () => {
    const err = Object.assign(new Error("Unexpected token '<' is not valid JSON"), { digest: "ab12cd34" });
    const c = mount(<RootError error={err} unstable_retry={() => {}} />);
    expect(c.textContent).toContain("加载遇到意外问题，重试即可恢复");
    const details = c.querySelector("[data-testid='trace-code-details']");
    expect(details?.textContent).toContain("Unexpected token");
    const outside = (c.textContent ?? "").replace(details?.textContent ?? "", "");
    expect(outside).not.toContain("Unexpected token");
  });

  it("admin 边界：同口径收纳（chunk 错误走更新提示）", () => {
    const err = Object.assign(new TypeError("Failed to fetch dynamically imported module: http://x/_next/static/chunk.js"), { digest: "zz99yy88" });
    const c = mount(<AdminError error={err} unstable_retry={() => {}} />);
    expect(c.textContent).toContain("页面刚刚完成更新或资源版本较旧");
    const details = c.querySelector("[data-testid='trace-code-details']");
    expect(details?.textContent).toContain("dynamically imported module");
    const outside = (c.textContent ?? "").replace(details?.textContent ?? "", "");
    expect(outside).not.toContain("dynamically imported");
    expect(outside).not.toContain("digest:");
  });
});
