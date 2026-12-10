import { test } from "node:test";
import assert from "node:assert/strict";
import { computeTermsDiff, isPaymentOverdue } from "./negotiation-diff.ts";

test("computeTermsDiff：金额变更产出中文标签条目，无变更不入表", () => {
  const diffs = computeTermsDiff(
    { amountYuan: 200, startsAt: "2026-12-20T09:00:00.000Z", customNotes: null },
    { amountYuan: 180, startsAt: "2026-12-20T09:00:00.000Z", customNotes: "自带工具" },
  );
  assert.equal(diffs.length, 2);
  const amt = diffs.find((d) => d.field === "amountYuan");
  assert.equal(amt?.label, "协议金额（元）");
  assert.equal(amt?.before, 200);
  assert.equal(amt?.after, 180);
  assert.equal(amt?.changeType, "modified");
  const note = diffs.find((d) => d.field === "customNotes");
  assert.equal(note?.changeType, "added");
});

test("computeTermsDiff：stages 整体对比，完全一致产出空数组", () => {
  const stages = [{ title: "上门", weightPct: 40, acceptance: "到场" }, { title: "交付", weightPct: 60, acceptance: "完成" }];
  assert.deepEqual(computeTermsDiff({ stages }, { stages: structuredClone(stages) }), []);
  const diffs = computeTermsDiff({ stages }, { stages: [{ ...stages[0], weightPct: 50 }, { ...stages[1], weightPct: 50 }] });
  assert.equal(diffs.length, 1);
  assert.equal(diffs[0].label, "分期计划");
});

test("isPaymentOverdue：deadline 缺失不过期，过期判定正确", () => {
  const now = Date.parse("2026-12-11T12:00:00.000Z");
  assert.equal(isPaymentOverdue(null, now), false);
  assert.equal(isPaymentOverdue("2026-12-12T12:00:00.000Z", now), false);
  assert.equal(isPaymentOverdue("2026-12-10T12:00:00.000Z", now), true);
});
