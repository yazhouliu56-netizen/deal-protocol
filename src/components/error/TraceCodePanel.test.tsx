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
