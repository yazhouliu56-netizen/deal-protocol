import { describe, it, expect } from "vitest";
import { resolveComplaintTarget } from "./complaint-target";

describe("resolveComplaintTarget（被举报方，恒非举报人）", () => {
  it("显式 payload target 优先（reported_user_id）", () => {
    expect(
      resolveComplaintTarget({
        reporterId: "reporter-1",
        payload: { reported_user_id: "bad-1" },
        contractParties: { customerId: "reporter-1", providerId: "bad-2" },
      }),
    ).toBe("bad-1");
  });

  it("无显式 target 时取合同对方（举报人是买家 → 服务方；反之亦然）", () => {
    expect(
      resolveComplaintTarget({
        reporterId: "reporter-1",
        payload: {},
        contractParties: { customerId: "reporter-1", providerId: "provider-9" },
      }),
    ).toBe("provider-9");
    expect(
      resolveComplaintTarget({
        reporterId: "provider-9",
        payload: null,
        contractParties: { customerId: "reporter-1", providerId: "provider-9" },
      }),
    ).toBe("reporter-1");
  });

  it("无合同行时回落协议对方", () => {
    expect(
      resolveComplaintTarget({
        reporterId: "reporter-1",
        protocolParties: { demanderId: "reporter-1", providerId: "provider-9" },
      }),
    ).toBe("provider-9");
  });

  it("显式 target 等于举报人时拒绝自指，回落对方当事人", () => {
    expect(
      resolveComplaintTarget({
        reporterId: "reporter-1",
        payload: { target_user_id: "reporter-1" },
        contractParties: { customerId: "reporter-1", providerId: "provider-9" },
      }),
    ).toBe("provider-9");
  });

  it("解析不出（举报人非任一方且无显式 target）→ null，禁止处置", () => {
    expect(
      resolveComplaintTarget({
        reporterId: "outsider-1",
        payload: {},
        contractParties: { customerId: "a", providerId: "b" },
      }),
    ).toBeNull();
    expect(
      resolveComplaintTarget({ reporterId: "outsider-1", payload: {} }),
    ).toBeNull();
    expect(resolveComplaintTarget({ reporterId: null, payload: null })).toBeNull();
    // 非当事方举报人仍可凭显式 target 定位被举报方
    expect(
      resolveComplaintTarget({
        reporterId: "outsider-1",
        payload: { target_user_id: "bad-1" },
        contractParties: { customerId: "a", providerId: "b" },
      }),
    ).toBe("bad-1");
  });
});
