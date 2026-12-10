// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const { redirectMock } = vi.hoisted(() => ({ redirectMock: vi.fn() }));

vi.mock("next/navigation", () => ({ redirect: redirectMock }));

import LoginPage from "./page";

describe("/login 服务端重定向收口（老版全页登录已迁 /dp/login）", () => {
  beforeEach(() => redirectMock.mockReset());

  it("无 next 时 307 至 /?auth=open（前台 AuthSheet 唤起口径）", async () => {
    await LoginPage({ searchParams: Promise.resolve({}) });
    expect(redirectMock).toHaveBeenCalledWith("/?auth=open");
  });

  it("4A 带 next 时透传回跳目标（proxy 深链拦截不丢页）", async () => {
    await LoginPage({ searchParams: Promise.resolve({ next: "/workspace/contracts/c1" }) });
    expect(redirectMock).toHaveBeenCalledWith("/?auth=open&next=%2Fworkspace%2Fcontracts%2Fc1");
  });

  it("非法 next（外站）被消毒丢弃", async () => {
    await LoginPage({ searchParams: Promise.resolve({ next: "//evil.example.com" }) });
    expect(redirectMock).toHaveBeenCalledWith("/?auth=open");
  });
});
