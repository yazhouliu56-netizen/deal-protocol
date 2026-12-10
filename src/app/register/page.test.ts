// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const { redirectMock } = vi.hoisted(() => ({ redirectMock: vi.fn() }));

vi.mock("next/navigation", () => ({ redirect: redirectMock }));

import RegisterPage from "./page";

describe("/register 服务端重定向收口（老版注册页已随登录迁 /dp/login）", () => {
  beforeEach(() => redirectMock.mockReset());

  it("无 next 时 307 至 /?auth=open（前台 AuthSheet 唤起口径）", async () => {
    await RegisterPage({ searchParams: Promise.resolve({}) });
    expect(redirectMock).toHaveBeenCalledWith("/?auth=open");
  });

  it("4A 带 next 时透传回跳目标", async () => {
    await RegisterPage({ searchParams: Promise.resolve({ next: "/workspace?view=provider" }) });
    expect(redirectMock).toHaveBeenCalledWith("/?auth=open&next=%2Fworkspace%3Fview%3Dprovider");
  });
});
