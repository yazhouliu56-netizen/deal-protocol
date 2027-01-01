/**
 * 管家第 2 切片考卷：候选代谈排序优先级（熟人/双核/性别/预算/信用）、
 * source_event_key 幂等键生成、按事件键去重、候选摘要脱敏口径。
 * 全部纯逻辑，不触 DB/LLM/网络。
 */
import { describe, expect, it } from "vitest";
import { rankCandidates, badgeLabels, type RankCandidateInput } from "@/base/concierge/candidate-ranker";
import {
  buildCandidateApprovalEventKey,
  buildClientMessageEventKey,
  buildContractPendingHeldEventKey,
  dedupeBySourceEventKey,
  summarizeCandidateApproval,
} from "@/lib/concierge/logic";
import type { CandidateApprovalPayload } from "@/lib/concierge/types";

function cand(overrides: Partial<RankCandidateInput>): RankCandidateInput {
  return {
    quoteId: "q1",
    providerId: "p1",
    displayName: "王师傅",
    quoteAmount: 200,
    verified: true,
    hasPoliceClearance: true,
    verifiedGender: null,
    creditScore: 80,
    isFixedProvider: false,
    householdServiceCount: 0,
    ...overrides,
  };
}

describe("rankCandidates 优先级", () => {
  it("家庭固定熟人且预算内 > 双核资质的普通候选", () => {
    const fixed = cand({ quoteId: "fixed", isFixedProvider: true });
    const dual = cand({ quoteId: "dual" });
    const r = rankCandidates([dual, fixed], { budgetCapYuan: 300 });
    expect(r.recommended?.quoteId).toBe("fixed");
    expect(r.recommended?.reasons).toContain("家庭固定熟人");
    expect(r.recommended?.reasons).toContain("报价在预算内");
  });

  it("双核资质（实名+无犯罪）高于仅实名", () => {
    const onlyVerified = cand({ quoteId: "v", hasPoliceClearance: false });
    const dual = cand({ quoteId: "d", hasPoliceClearance: true });
    const r = rankCandidates([onlyVerified, dual], { budgetCapYuan: 300 });
    expect(r.recommended?.quoteId).toBe("d");
    expect(badgeLabels(dual)).toEqual(["实名已核", "无犯罪证明已核"]);
  });

  it("固定熟人超预算时加权弱于预算内但仍高于无资质者（优先开关开启）", () => {
    const fixedOver = cand({ quoteId: "fo", isFixedProvider: true, quoteAmount: 900, verified: false, hasPoliceClearance: false, creditScore: 40 });
    const plainIn = cand({ quoteId: "pi", quoteAmount: 200, verified: false, hasPoliceClearance: false, creditScore: 40 });
    const r = rankCandidates([plainIn, fixedOver], { budgetCapYuan: 300 });
    expect(r.ranked[0]?.quoteId).toBe("fo");
  });

  it("关闭优先开关时固定熟人仅弱加权，可被双核预算内候选反超", () => {
    const fixed = cand({ quoteId: "f", isFixedProvider: true, verified: false, hasPoliceClearance: false, creditScore: 50 });
    const dual = cand({ quoteId: "d", creditScore: 50 });
    const r = rankCandidates([fixed, dual], { budgetCapYuan: 300, preferFixedProvider: false });
    expect(r.recommended?.quoteId).toBe("d");
  });

  it("同性别请求且性别已知匹配时加分并出标签", () => {
    const match = cand({ quoteId: "m", verifiedGender: "female", verified: false, hasPoliceClearance: false, creditScore: 50 });
    const other = cand({ quoteId: "o", verifiedGender: "male", verified: false, hasPoliceClearance: false, creditScore: 50 });
    const r = rankCandidates([other, match], { budgetCapYuan: 300, sameGenderRequested: true, preferredGender: "female" });
    expect(r.recommended?.quoteId).toBe("m");
    expect(r.recommended?.reasons).toContain("同性别优先匹配");
  });

  it("同性别请求但期望性别未知时不臆测加分", () => {
    const female = cand({ quoteId: "f", verifiedGender: "female" });
    const r = rankCandidates([female], { sameGenderRequested: true, preferredGender: null });
    expect(r.recommended?.reasons).not.toContain("同性别优先匹配");
  });

  it("同分时报价更低者优先（确定性 tiebreak）", () => {
    const expensive = cand({ quoteId: "e", quoteAmount: 260 });
    const cheap = cand({ quoteId: "c", quoteAmount: 180 });
    const r = rankCandidates([expensive, cheap], { budgetCapYuan: 300 });
    expect(r.ranked.map((x) => x.quoteId)).toEqual(["c", "e"]);
  });

  it("空候选与非法金额返回空推荐", () => {
    expect(rankCandidates([], {})).toEqual({ recommended: null, alternatives: [], ranked: [] });
    expect(rankCandidates([cand({ quoteAmount: 0 })], {}).recommended).toBeNull();
  });
});

describe("source_event_key 幂等键", () => {
  it("候选审批键随报价数/主推变化", () => {
    expect(buildCandidateApprovalEventKey("d1", 3, "q9")).toBe("candidate_approval:d1:3:q9");
    expect(buildCandidateApprovalEventKey("d1", 4, "q9")).not.toBe(buildCandidateApprovalEventKey("d1", 3, "q9"));
    expect(buildCandidateApprovalEventKey("d1", -2, "q9")).toBe("candidate_approval:d1:0:q9");
  });

  it("合同待托管键与客户端消息键稳定生成", () => {
    expect(buildContractPendingHeldEventKey("c1")).toBe("contract_pending_held:c1");
    expect(buildClientMessageEventKey("user-123")).toBe("client:user-123");
  });

  it("dedupeBySourceEventKey 保留首次、null 键不去重", () => {
    const rows = [
      { id: "1", sourceEventKey: "k1" },
      { id: "2", sourceEventKey: "k1" },
      { id: "3", sourceEventKey: null },
      { id: "4", sourceEventKey: null },
      { id: "5", sourceEventKey: "k2" },
    ];
    expect(dedupeBySourceEventKey(rows).map((r) => r.id)).toEqual(["1", "3", "4", "5"]);
  });
});

describe("summarizeCandidateApproval", () => {
  it("只含脱敏昵称/金额/徽章标签，逐项列出对比", () => {
    const payload: CandidateApprovalPayload = {
      demandId: "d1",
      demandTitle: "家庭保洁",
      topQuoteId: "q1",
      quoteCount: 2,
      candidates: [
        { ...cand({ quoteId: "q1" }), score: 50, reasons: [] },
        { ...cand({ quoteId: "q2", displayName: "李师傅", quoteAmount: 180, isFixedProvider: true }), score: 55, reasons: [] },
      ],
    };
    const text = summarizeCandidateApproval(payload);
    expect(text).toContain("家庭保洁");
    expect(text).toContain("王师傅");
    expect(text).toContain("李师傅");
    expect(text).toContain("家庭固定熟人");
    expect(text).not.toContain("138");
  });
});
