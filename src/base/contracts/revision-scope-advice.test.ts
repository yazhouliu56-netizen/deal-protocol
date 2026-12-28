import { test } from "node:test";
import assert from "node:assert/strict";
import { adviseRevisionScope } from "./revision-scope-advice.ts";

test("原范围未修好 → 常规契约内微调（低分）", () => {
  const a = adviseRevisionScope({
    scopeSummary: "厨房水槽维修 接缝缠生料带 拍照确认",
    comment: "水槽下方接口还是渗水没修好，请重新缠生料带",
    round: 2,
  });
  assert.equal(a.recommendation, "in_scope");
  assert.equal(a.label, "常规契约内微调");
  assert.ok(a.score <= 35);
  assert.equal(a.round, 2);
  assert.ok(a.rationale.length > 0);
});

test("顺便新增一间/扩大面积 → 疑似超范围（高分，引导增项）", () => {
  const a = adviseRevisionScope({
    scopeSummary: "客厅日常保洁 一口价",
    comment: "保洁辛苦了，顺便再加一间主卧精细打扫，面积也扩大到全屋都做一下",
    round: 3,
  });
  assert.equal(a.recommendation, "likely_out_of_scope");
  assert.equal(a.label, "疑似新增需求/超范围扩展，可协商走增项");
  assert.ok(a.score >= 65);
  assert.equal(a.round, 3);
});

test("无明确信号 → unclear 居中档；轮次缺省回落 1；分数恒在 0~100", () => {
  const a = adviseRevisionScope({ comment: "请再看看" });
  assert.equal(a.recommendation, "unclear");
  assert.equal(a.round, 1);
  assert.ok(a.score >= 0 && a.score <= 100);
  assert.ok(a.rationale.some((r) => r.includes("未命中")));
});

test("原协议要点重合 → 降分并写明比对依据（留痕可查）", () => {
  const a = adviseRevisionScope({
    scopeSummary: "精油SPA 60分钟 健康声明",
    comment: "精油SPA的健康声明里长辈的高血压禁忌没有写上，请补上",
    round: 2,
  });
  assert.ok(a.rationale.some((r) => r.includes("原协议要点")));
  assert.ok(a.score < 50);
});
