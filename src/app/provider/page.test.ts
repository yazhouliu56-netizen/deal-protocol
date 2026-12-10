// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const { redirectMock } = vi.hoisted(() => ({ redirectMock: vi.fn() }));

vi.mock("next/navigation", () => ({ redirect: redirectMock }));

import ProviderPage from "./page";

describe("/provider 重定向收敛（4A：不再指向不存在的 /dp/provider）", () => {
  beforeEach(() => redirectMock.mockReset());

  it("307 至工作台服务方视角 /workspace?view=provider", () => {
    ProviderPage();
    expect(redirectMock).toHaveBeenCalledWith("/workspace?view=provider");
  });
});
