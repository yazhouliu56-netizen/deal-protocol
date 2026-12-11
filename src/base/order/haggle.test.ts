import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildHaggleOptions,
  canHaggle,
  claimToHaggleCard,
  describeFairness,
  meanOfQuotes,
  normalizePolishStructured,
  parsePolishStructuredText,
  sanitizePolishDraft,
} from "./haggle.ts";

test("均值口径：过滤无效报价，无报价回落null", () => {
  assert.equal(meanOfQuotes([150, 130, 170]), 150);
  assert.equal(meanOfQuotes([150, undefined, -5, NaN]), 150);
  assert.equal(meanOfQuotes([]), null);
  assert.equal(meanOfQuotes([undefined]), null);
});

test("超均值20%警示触发", () => {
  assert.equal(describeFairness(150, 100).warn, true);
  assert.equal(describeFairness(120, 100).warn, false);
  assert.equal(describeFairness(150, null).warn, false);
});

test("三档发送链：价格单调不增＋守底取均值", () => {
  const opts = buildHaggleOptions(150, 130, 200);
  assert.equal(opts.map((o) => o.tier).join(","), "quick,small,hold");
  assert.deepEqual(opts.map((o) => o.priceYuan), [150, 143, 130]);
  const noMean = buildHaggleOptions(150, null, 200);
  assert.equal(noMean[2].priceYuan, 200);
});

test("3轮上限", () => {
  assert.equal(canHaggle(0), true);
  assert.equal(canHaggle(2), true);
  assert.equal(canHaggle(3), false);
});

test("润话术输入清洗", () => {
  assert.equal(sanitizePolishDraft("  便宜点 "), "便宜点");
  assert.equal(sanitizePolishDraft("```便宜点```"), "便宜点");
  assert.equal(sanitizePolishDraft("   "), null);
  assert.equal(sanitizePolishDraft(123), null);
  assert.equal(sanitizePolishDraft("x".repeat(200))?.length, 120);
});

test("T2: 仅改价产确认卡", () => {  const wave = { id: "w1", budget: 150, basics: { time: "明晚", category: "保洁" } };
  const card = claimToHaggleCard({ id: "c1", price: 130, responderId: "resp-abc123" }, wave, 1000);
  assert.ok(card);
  assert.equal(card.state, "ready");
  assert.equal(card.price.totalYuan, 130);
  assert.match(card.traceId, /intent-haggle-c1/);
  assert.equal(claimToHaggleCard({ id: "c1", price: 150, responderId: "r" }, wave, 1000), null);
  assert.equal(claimToHaggleCard({ id: "c1", responderId: "r" }, wave, 1000), null);
});

test("6 结构化微调：金额/时间/分期/条款/理由全提取", () => {
  const s = normalizePolishStructured({
    polished: "明天下午四点到场，加收 50 元材料费，分两期验收。",
    amountYuan: 250,
    startsAtISO: null,
    timeText: "明天下午四点",
    stages: [
      { title: "到场施工", weightPct: 50, acceptance: "到场打卡" },
      { title: "完工验收", weightPct: 50, acceptance: "完工照片确认" },
    ],
    notes: "明天下午四点到场，加收 50 元材料费，分两期验收。",
    reason: "材料涨价",
  });
  assert.ok(s);
  assert.equal(s.amountYuan, 250);
  assert.equal(s.startsAtISO, undefined, "相对时间不硬转 ISO");
  assert.equal(s.timeText, "明天下午四点");
  assert.equal(s.stages?.length, 2);
  assert.equal(s.reason, "材料涨价");
});

test("6 结构化围栏：分期合计不为100整组丢弃；非法金额丢弃；毒丸文本回 null", () => {
  const bad = normalizePolishStructured({
    polished: "x",
    amountYuan: -5,
    stages: [{ title: "一期", weightPct: 30, acceptance: "验收" }],
    startsAtISO: "not-a-date",
  });
  assert.ok(bad);
  assert.equal(bad.amountYuan, undefined);
  assert.equal(bad.stages, undefined);
  assert.equal(bad.startsAtISO, undefined);
  assert.equal(normalizePolishStructured("nope"), null);
  assert.equal(normalizePolishStructured({}), null);
  assert.equal(parsePolishStructuredText("纯文本润色没有JSON"), null);
  const fenced = parsePolishStructuredText('```json\n{"polished":"条款","amountYuan":99}\n```');
  assert.equal(fenced?.amountYuan, 99);
});
