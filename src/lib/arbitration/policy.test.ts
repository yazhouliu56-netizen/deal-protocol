import { describe, expect, it } from "vitest";

import {
  APPEAL_WINDOW_HOURS,
  DEFAULT_ARBITRATION_POLICY,
  appealDeadline,
  classifyEvidence,
  decideRefundTiming,
  determineTierWithPolicy,
  evaluateIssuance,
  parseVerdictEnvelope,
  resolvePolicy,
} from "./policy";

describe("arbitration policy（ADR-0021）", () => {
  it("全局默认与历史硬编码一致：200/2000/0.85", () => {
    expect(DEFAULT_ARBITRATION_POLICY.easyMaxAmount).toBe(200);
    expect(DEFAULT_ARBITRATION_POLICY.mediumMaxAmount).toBe(2000);
    expect(DEFAULT_ARBITRATION_POLICY.autoConfidence).toBe(0.85);
  });

  it("家政通道推导：green 200 → EASY 上限，yellow 500 → MEDIUM 上限", () => {
    const p = resolvePolicy({ green: { maxAmount: 200 }, yellow: { maxAmount: 500 } });
    expect(determineTierWithPolicy(200, p)).toBe("EASY");
    expect(determineTierWithPolicy(201, p)).toBe("MEDIUM");
    expect(determineTierWithPolicy(500, p)).toBe("MEDIUM");
    expect(determineTierWithPolicy(501, p)).toBe("HARD");
  });

  it("约局通道推导：500/2000（同金额在家政是 HARD，在约局是 MEDIUM）", () => {
    const hk = resolvePolicy({ green: { maxAmount: 200 }, yellow: { maxAmount: 500 } });
    const meetup = resolvePolicy({ green: { maxAmount: 500 }, yellow: { maxAmount: 2000 } });
    expect(determineTierWithPolicy(300, hk)).toBe("MEDIUM");
    expect(determineTierWithPolicy(300, meetup)).toBe("EASY");
    expect(determineTierWithPolicy(1500, meetup)).toBe("MEDIUM");
    expect(determineTierWithPolicy(2001, meetup)).toBe("HARD");
  });

  it("弹药显式值优先于通道推导", () => {
    const p = resolvePolicy(
      { green: { maxAmount: 200 }, yellow: { maxAmount: 500 } },
      { easyMaxAmount: 100, autoConfidence: 0.9 },
    );
    expect(p.easyMaxAmount).toBe(100);
    expect(p.mediumMaxAmount).toBe(500);
    expect(p.autoConfidence).toBe(0.9);
  });

  it("无通道无覆盖 → 全局默认（动态长尾弹药兜底）", () => {
    const p = resolvePolicy(null, null);
    expect(p).toMatchObject({ easyMaxAmount: 200, mediumMaxAmount: 2000, autoConfidence: 0.85 });
  });
});

describe("classifyEvidence", () => {
  it("缺失三态 → NONE（null/空串/“无证据”/空对象/空数组）", () => {
    expect(classifyEvidence(null)).toBe("NONE");
    expect(classifyEvidence(undefined)).toBe("NONE");
    expect(classifyEvidence("")).toBe("NONE");
    expect(classifyEvidence("  ")).toBe("NONE");
    expect(classifyEvidence("无证据")).toBe("NONE");
    expect(classifyEvidence({})).toBe("NONE");
    expect(classifyEvidence([])).toBe("NONE");
  });

  it("有内容无核验清单 → PARTIAL", () => {
    expect(classifyEvidence("师傅迟到照片")).toBe("PARTIAL");
    expect(classifyEvidence({ photo: "ipfs://x" })).toBe("PARTIAL");
    expect(classifyEvidence(["a"])).toBe("PARTIAL");
  });

  it("required 逐项命中 → COMPLETE，缺一项 → PARTIAL", () => {
    const req = ["before_photo", "after_photo"];
    expect(classifyEvidence({ before_photo: "a", after_photo: "b" }, req)).toBe("COMPLETE");
    expect(classifyEvidence({ before_photo: "a" }, req)).toBe("PARTIAL");
  });
});

describe("evaluateIssuance 签发门禁", () => {
  const ok = {
    tier: "EASY" as const,
    confidence: 0.9,
    evidence: "PARTIAL" as const,
    agreementSigned: false,
    responderCounterEvidence: false,
  };

  it("全门禁通过 → AUTO（协议未验证只留痕不阻塞）", () => {
    const v = evaluateIssuance(ok);
    expect(v.decision).toBe("AUTO");
    expect(v.reasons).toEqual([]);
    expect(v.notes).toContain("agreement-unverified");
  });

  it("HARD 无证据完备不自动（议会级置信＋COMPLETE 才放行）", () => {
    const v = evaluateIssuance({ ...ok, tier: "HARD", confidence: 1 });
    expect(v.decision).toBe("REVIEW");
    expect(v.reasons).toContain("hard-needs-review");
    const auto = evaluateIssuance({ ...ok, tier: "HARD", confidence: 0.9, evidence: "COMPLETE" });
    expect(auto.decision).toBe("AUTO");
    expect(auto.reasons).toEqual([]);
  });

  it("置信度低于自动线 → REVIEW", () => {
    const v = evaluateIssuance({ ...ok, confidence: 0.84 });
    expect(v.decision).toBe("REVIEW");
    expect(v.reasons).toContain("low-confidence");
  });

  it("证据缺失 → REVIEW（“无证据”字符串自动不再直通）", () => {
    const v = evaluateIssuance({ ...ok, evidence: classifyEvidence("无证据") });
    expect(v.decision).toBe("REVIEW");
    expect(v.reasons).toContain("no-evidence");
  });

  it("第1C刀：存在反证不再无条件转人工（已双向质证，按置信正常 AUTO）", () => {
    const v = evaluateIssuance({ ...ok, responderCounterEvidence: true });
    expect(v.decision).toBe("AUTO");
    expect(v.reasons).not.toContain("counter-evidence-manual");
  });

  it("第1C刀：存在反证但低置信仍转人工（真实风控门保留）", () => {
    const v = evaluateIssuance({ ...ok, confidence: 0.5, responderCounterEvidence: true });
    expect(v.decision).toBe("REVIEW");
    expect(v.reasons).toContain("low-confidence");
    expect(v.reasons).not.toContain("counter-evidence-manual");
  });

  it("多拦截原因全部收集（审计完备）", () => {
    const v = evaluateIssuance({ ...ok, tier: "HARD", confidence: 0.5, evidence: "NONE" });
    expect(v.reasons).toEqual(expect.arrayContaining(["hard-needs-review", "low-confidence", "no-evidence"]));
  });

  it("弹药可调高自动线（品类收紧）", () => {
    const strict = { ...DEFAULT_ARBITRATION_POLICY, autoConfidence: 0.95 };
    expect(evaluateIssuance(ok, strict).decision).toBe("REVIEW");
    expect(evaluateIssuance({ ...ok, confidence: 0.96 }, strict).decision).toBe("AUTO");
  });
});

describe("appealDeadline", () => {
  it("终裁 + 72h（窗内资金冻结不划转）", () => {
    expect(APPEAL_WINDOW_HOURS).toBe(72);
    expect(appealDeadline(1_000_000)).toBe(1_000_000 + 72 * 3600 * 1000);
  });
});

describe("parseVerdictEnvelope（深夜特工演练吸收：信封坏＝转人工不猜金额）", () => {
  it("新格式：金额＋申诉窗", () => {
    const env = parseVerdictEnvelope(
      JSON.stringify({ providerAmount: 200, customerAmount: 150, gate: {}, appealUntil: 999 }),
    );
    expect(env).toEqual({ providerAmount: 200, customerAmount: 150, appealUntil: 999 });
  });

  it("旧格式兼容：无窗＝到期（直接可划转）", () => {
    const env = parseVerdictEnvelope(JSON.stringify({ providerAmount: 200, customerAmount: 150 }));
    expect(env?.appealUntil).toBeNull();
  });

  it("坏信封→null（缺字段/非 JSON/空），调用方转人工", () => {
    expect(parseVerdictEnvelope(JSON.stringify({ providerAmount: 200 }))).toBeNull();
    expect(parseVerdictEnvelope("not-json{{")).toBeNull();
    expect(parseVerdictEnvelope(null)).toBeNull();
    expect(parseVerdictEnvelope({})).toBeNull();
  });
});

describe("decideRefundTiming 划转唯一闸口", () => {
  it("REVIEW → 只排队人工（置信/证据再好也不划）", () => {
    expect(decideRefundTiming("REVIEW", null, 1_000)).toBe("QUEUE_REVIEW");
  });

  it("AUTO 窗内 → 冻结（毫秒边界：恰到期＝可划）", () => {
    expect(decideRefundTiming("AUTO", 2_000, 1_999)).toBe("HOLD_APPEAL");
    expect(decideRefundTiming("AUTO", 2_000, 2_000)).toBe("REFUND");
    expect(decideRefundTiming("AUTO", 2_000, 2_001)).toBe("REFUND");
  });

  it("AUTO 无窗（旧信封）→ 直接划转", () => {
    expect(decideRefundTiming("AUTO", null, 1_000)).toBe("REFUND");
  });
});
