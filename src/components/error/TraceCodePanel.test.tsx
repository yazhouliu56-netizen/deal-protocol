// @vitest-environment jsdom
/** 第5刀短码面板考卷：展示 REF 短码、keepalive 静默上报且载荷零 PII、复制按钮在位。 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import TraceCodePanel from "./TraceCodePanel";

describe("TraceCodePanel", () => {
  afterEach(() => {
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
  });

  it("展示合法 REF 短码并静默上报（payload 仅白名单字段）", async () => {
    const fetchMock = vi.fn(async () => ({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    act(() => {
      root.render(<TraceCodePanel source="root" digest="d1a2b3c4" errorName="TypeError" />);
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
    const shown = container.querySelector("[data-testid='trace-code-value']")?.textContent ?? "";
    expect(shown).toMatch(/^REF-[2-9A-HJ-KM-NP-TV-Z]{8}$/);
    expect(container.textContent).toContain("把这个短码发给 AI 助手即可定位");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, { body: string; keepalive?: boolean }];
    expect(url).toBe("/api/telemetry/client-error");
    expect(init.keepalive).toBe(true);
    const payload = JSON.parse(init.body) as Record<string, unknown>;
    expect(payload.ref).toBe(shown);
    expect(payload.kind).toBe("TypeError");
    expect(Object.keys(payload).sort()).toEqual(["digest", "kind", "ref", "route", "source"]);
    expect(container.querySelector("[data-testid='trace-code-copy']")).not.toBeNull();
    act(() => root.unmount());
    container.remove();
  });

  it("detailText 只进折叠 details 本地渲染，绝不进入遥测载荷", async () => {
    const fetchMock = vi.fn(async () => ({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    const detail = "Error: Module factory is not available SECRET-DETAIL-TEXT";
    act(() => {
      root.render(<TraceCodePanel source="root" digest="d1a2b3c4" errorName="Error" detailText={detail} />);
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    const details = container.querySelector("[data-testid='trace-code-details']") as HTMLDetailsElement | null;
    expect(details).not.toBeNull();
    expect(details?.hasAttribute("open")).toBe(false);
    expect(details?.textContent).toContain("SECRET-DETAIL-TEXT");
    expect(details?.querySelector("summary")?.textContent).toContain("技术详情（仅供排障参考）");
    const body = String((fetchMock.mock.calls[0] as unknown as [string, { body: string }])[1].body);
    expect(body).not.toContain("SECRET-DETAIL-TEXT");
    expect(body).not.toContain("module factory");
    expect(Object.keys(JSON.parse(body)).sort()).toEqual(["digest", "kind", "ref", "route", "source"]);
    act(() => root.unmount());
    container.remove();
  });

  it("一键清缓存：首次清 caches+注销 SW 并写防循环标记", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true })));
    window.sessionStorage.clear();
    const del = vi.fn(async () => true);
    vi.stubGlobal("caches", { keys: async () => ["offline-precache-v1", "serwist-precache-v2"], delete: del });
    const unreg = vi.fn(async () => true);
    Object.defineProperty(window.navigator, "serviceWorker", { configurable: true, value: { getRegistrations: async () => [{ unregister: unreg }] } });
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    act(() => { root.render(<TraceCodePanel source="root" />); });
    const btn = container.querySelector("[data-testid='trace-code-clear-cache']") as HTMLButtonElement | null;
    expect(btn?.textContent).toContain("清除缓存并重新加载");
    await act(async () => { btn?.click(); await new Promise((r) => setTimeout(r, 10)); });
    expect(del).toHaveBeenCalledWith("offline-precache-v1");
    expect(del).toHaveBeenCalledWith("serwist-precache-v2");
    expect(unreg).toHaveBeenCalledTimes(1);
    expect(window.sessionStorage.getItem("oto:cache-clear-reload")).toBe("1");
    act(() => root.unmount());
    container.remove();
  });

  it("plain 模式（global-error 无全局样式）：内联样式渲染短码", () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true })));
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    act(() => {
      root.render(<TraceCodePanel source="global" plain />);
    });
    expect(container.textContent).toMatch(/REF-[2-9A-HJ-KM-NP-TV-Z]{8}/);
    act(() => root.unmount());
    container.remove();
  });
});
