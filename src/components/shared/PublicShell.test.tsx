// @vitest-environment jsdom
/** UI 第 4 刀考卷：公开页大字版开关与工作台同一持久化（localStorage + cookie 双写 + html class）。 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ELDER_MODE_COOKIE_KEY, ELDER_MODE_STORAGE_KEY, readElderModePref } from "@/lib/elder-mode";
import { PublicShellHeader } from "./PublicShell";

const mounted: Array<{ root: ReturnType<typeof createRoot>; container: HTMLDivElement }> = [];

function mountHeader() {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => { root.render(<PublicShellHeader />); });
  mounted.push({ root, container });
  return container;
}

beforeEach(() => {
  window.localStorage.clear();
  document.cookie = `${ELDER_MODE_COOKIE_KEY}=; path=/; max-age=0`;
  document.documentElement.classList.remove("elder-mode");
});

afterEach(() => {
  for (const m of mounted.splice(0)) {
    act(() => m.root.unmount());
    m.container.remove();
  }
});

describe("PublicShell 大字版开关", () => {
  it("默认关；点击开启后双写持久化生效 + html 落 class + aria-pressed 同步", async () => {
    const c = mountHeader();
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    const btn = c.querySelector('[data-testid="elder-mode-toggle-public"]') as HTMLButtonElement | null;
    expect(btn).not.toBeNull();
    expect(btn?.textContent).toContain("大字版关");
    expect(btn?.getAttribute("aria-pressed")).toBe("false");

    await act(async () => { btn?.click(); });
    expect(window.localStorage.getItem(ELDER_MODE_STORAGE_KEY)).toBe("1");
    expect(document.cookie).toContain(`${ELDER_MODE_COOKIE_KEY}=1`);
    expect(document.documentElement.classList.contains("elder-mode")).toBe(true);
    expect(btn?.getAttribute("aria-pressed")).toBe("true");
    expect(btn?.textContent).toContain("大字版开");
    expect(readElderModePref()).toBe(true);

    await act(async () => { btn?.click(); });
    expect(window.localStorage.getItem(ELDER_MODE_STORAGE_KEY)).toBe("0");
    expect(document.cookie).toContain(`${ELDER_MODE_COOKIE_KEY}=0`);
    expect(document.documentElement.classList.contains("elder-mode")).toBe(false);
    expect(readElderModePref()).toBe(false);
  });

  it("cookie=0 优先于 localStorage 旧值 1（SSR 首屏口径）", () => {
    window.localStorage.setItem(ELDER_MODE_STORAGE_KEY, "1");
    document.cookie = `${ELDER_MODE_COOKIE_KEY}=0; path=/`;
    expect(readElderModePref()).toBe(false);
  });
});
