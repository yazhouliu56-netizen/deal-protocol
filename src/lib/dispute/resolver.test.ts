// @vitest-environment node
/** 第1C刀考卷：resolver 双向透传——双方证据均归一脱敏后进入仲裁请求。 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const arbitrateMock = vi.fn();
vi.mock("@/lib/arbitration", () => ({
  arbitrate: (...args: unknown[]) => arbitrateMock(...args),
}));
vi.mock("@/modules/m11-evidence-log/evidence-chain", () => ({
  appendEvidence: vi.fn(async () => ({ id: "ev-1" })),
}));
vi.mock("@/modules/m07-credit/credit-engine", () => ({
  updateCredit: vi.fn(async () => ({ success: true })),
}));

const DISPUTE_ROW = {
  id: "disp-1", contract_id: "ct-1", reason: "result-mismatch", initiator_id: "cust1",
  evidence: { text: "保洁结果和约定不符，电话13800138000", photos: ["a.jpg"] },
  responder_evidence: { text: "已经免费返工", photos: [] },
};
const CONTRACT_ROW = {
  amount: 100, customer_id: "cust1", provider_id: "prov1", protocol_id: null,
  terms: JSON.stringify({ title: "保洁服务" }),
};

class FakeChain {
  constructor(private table: string) {}
  select() { return this; }
  eq() { return this; }
  in() { return this; }
  order() { return this; }
  limit() { return Promise.resolve({ data: [], error: null }); }
  single() {
    if (this.table === "disputes") return Promise.resolve({ data: DISPUTE_ROW });
    if (this.table === "contracts") return Promise.resolve({ data: CONTRACT_ROW });
    return Promise.resolve({ data: null });
  }
  maybeSingle() { return this.single(); }
  update() { return this; }
  insert() { return this; }
  then(res: (v: unknown) => void, rej?: (e: unknown) => void) {
    return Promise.resolve({ error: null, data: null }).then(res, rej);
  }
}
vi.mock("@/lib/supabase-client", () => ({
  getServiceClient: () => ({ from: (table: string) => new FakeChain(table) }),
}));

const { resolveDispute } = await import("./resolver");

beforeEach(() => {
  arbitrateMock.mockReset();
  arbitrateMock.mockResolvedValue({
    resolution: "裁决", providerAmount: 50, customerAmount: 50, confidence: 0.9, loserId: "",
  });
});

describe("resolveDispute 双向质证透传（第1C刀）", () => {
  it("发起方与被投诉方证据均归一脱敏后进入 arbitrate 请求", async () => {
    await resolveDispute("disp-1");
    expect(arbitrateMock).toHaveBeenCalledTimes(1);
    const req = arbitrateMock.mock.calls[0][0] as {
      evidence?: unknown; responderEvidence?: unknown;
    };
    const evidenceText = JSON.stringify(req.evidence ?? "");
    const responderText = JSON.stringify(req.responderEvidence ?? "");
    expect(evidenceText).toContain("保洁结果和约定不符");
    expect(evidenceText).toContain("图片凭证 1 张");
    expect(evidenceText).not.toContain("13800138000");
    expect(evidenceText).not.toContain("[object Object]");
    expect(responderText).toContain("已经免费返工");
    expect(responderText).not.toContain("[object Object]");
  });
});
