// @vitest-environment jsdom
/**
 * 水合根源回归考卷（4B 修复）：SessionProvider 首帧 loading 必须两端恒 true。
 * 旧实现以 getBrowserSupabase()==null 做初值（服务端 true / 浏览器 false）必炸 Hydration Mismatch。
 * 本考卷以"浏览器客户端存在"（旧口径下初值 false）的最不利条件复现并锁死修复。
 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

const fakeClient = {
  auth: {
    getSession: vi.fn(async () => ({ data: { session: null } })),
    onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
  },
};

vi.mock("@/lib/supabase-browser", () => ({
  getBrowserSupabase: () => fakeClient,
}));

import SessionProvider, { useSession } from "./SessionProvider";

const seen: boolean[] = [];
function Probe() {
  const { loading } = useSession();
  seen.push(loading);
  return null;
}

const mounted: Array<{ root: ReturnType<typeof createRoot>; container: HTMLDivElement }> = [];
afterEach(() => {
  for (const m of mounted.splice(0)) {
    act(() => m.root.unmount());
    m.container.remove();
  }
  seen.length = 0;
});

describe("SessionProvider 水合首帧一致性", () => {
  it("客户端首帧 loading === true（与 SSR 同口径）", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    mounted.push({ root, container });
    await act(async () => {
      root.render(
        <SessionProvider>
          <Probe />
        </SessionProvider>,
      );
    });
    expect(seen[0]).toBe(true);
    // 会话落定后终值 false
    expect(seen[seen.length - 1]).toBe(false);
  });

  it("SSR renderToString 首帧同样以 loading=true 起步", () => {
    renderToString(
      <SessionProvider>
        <Probe />
      </SessionProvider>,
    );
    expect(seen[0]).toBe(true);
  });
});
