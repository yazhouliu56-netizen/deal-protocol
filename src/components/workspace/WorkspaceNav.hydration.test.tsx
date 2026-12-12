// @vitest-environment jsdom
/**
 * WorkspaceShell 水合一致性考卷（4B 修复）：
 * 首帧（mounted 前）两端统一"正在确认登录状态…"占位；mounted 后才出登录卡与快捷按钮。
 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const sessionHolder = vi.hoisted(() => ({
  current: {
    user: null as null | { id: string; email: string; name: string; role: string; roles: string },
    loading: true,
  },
}));

vi.mock("@/components/SessionProvider", () => ({
  useSession: () => sessionHolder.current,
}));
vi.mock("@/lib/supabase-browser", () => ({
  getBrowserSupabase: () => null,
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => "/",
}));

import WorkspaceShell from "./WorkspaceNav";
import { NotificationProvider } from "@/components/providers/NotificationProvider";

const wrap = (el: React.ReactNode) => <NotificationProvider>{el}</NotificationProvider>;

beforeAll(() => {
  if (typeof globalThis.requestAnimationFrame !== "function") {
    globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) =>
      setTimeout(() => cb(Date.now()), 0)) as unknown as typeof requestAnimationFrame;
    globalThis.cancelAnimationFrame = ((id: number) =>
      clearTimeout(id)) as unknown as typeof cancelAnimationFrame;
  }
});

const mounted: Array<{ root: ReturnType<typeof createRoot>; container: HTMLDivElement }> = [];
afterEach(() => {
  for (const m of mounted.splice(0)) {
    act(() => m.root.unmount());
    m.container.remove();
  }
  sessionHolder.current = { user: null, loading: true };
});

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("WorkspaceShell SSR 首帧一致性", () => {
  it("SSR 输出为登录确认占位（无登录卡、无快捷按钮、无品牌标题）", () => {
    const html = renderToString(wrap(<WorkspaceShell>child</WorkspaceShell>));
    expect(html).toContain("正在确认登录状态");
    expect(html).not.toContain("通用 OTO 智能交易平台");
    expect(html).not.toContain("一键登录");
  });

  it("客户端首帧与 SSR 同为占位；mounted 后游客在首页见顶栏登录钮 + 子内容（模块1 拆墙）", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    mounted.push({ root, container });
    act(() => {
      root.render(wrap(<WorkspaceShell>child</WorkspaceShell>));
    });
    // 首帧：占位，与 SSR 完全同构
    expect(container.textContent).toContain("正在确认登录状态");
    expect(container.textContent).not.toContain("登录 / 注册");

    // 会话落定（loading=false）后等 mounted 生效（rAF）
    sessionHolder.current = { user: null, loading: false };
    await act(async () => {
      await wait(80);
    });
    expect(container.textContent).toContain("通用 OTO 智能交易平台");
    expect(container.textContent).toContain("登录 / 注册");
    // 模块1：游客在首页不再被登录墙吞掉 children（对话舱可体验）。
    expect(container.textContent).toContain("child");
    expect(container.textContent).not.toContain("正在确认登录状态");

    // 5B：登录态顶栏含语音播报开关（mounted 后渲染，无水合风险）
    sessionHolder.current = {
      user: { id: "u1", email: "a@b.test", name: "测试用户", role: "both", roles: "[]" },
      loading: false,
    };
    await act(async () => {
      root.render(wrap(<WorkspaceShell>child</WorkspaceShell>));
      await wait(20);
    });
    expect(container.textContent).toContain("语音播报");
  });
});
