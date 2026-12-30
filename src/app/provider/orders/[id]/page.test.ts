// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from "vitest";

const state = vi.hoisted(() => ({ contractId: null as string | null }));

vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT:${url}`);
  },
}));

vi.mock("@/lib/supabase-client", () => ({
  getServiceClient: () => ({
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({ data: state.contractId ? { id: state.contractId } : null, error: null }),
        }),
      }),
    }),
  }),
}));

import OrderDetailPage from "./page";

describe("/provider/orders/[id] 退役重定向", () => {
  beforeEach(() => {
    state.contractId = null;
  });

  it("已有合同 → 重定向统一合同工作台", async () => {
    state.contractId = "contract-42";
    await expect(
      OrderDetailPage({ params: Promise.resolve({ id: "demand-1" }) }),
    ).rejects.toThrow("REDIRECT:/workspace/contracts/contract-42");
  });

  it("无合同 → 回服务者工作台", async () => {
    await expect(
      OrderDetailPage({ params: Promise.resolve({ id: "demand-1" }) }),
    ).rejects.toThrow("REDIRECT:/workspace?view=provider");
  });
});
