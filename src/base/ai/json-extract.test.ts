import { test } from "node:test";
import assert from "node:assert/strict";
import { extractJsonArray, extractJsonObject, extractJsonValue } from "./json-extract.ts";

test("4A 严格提取：整串 JSON 直通", () => {
  assert.deepEqual(extractJsonObject('{"a":1,"b":[2,3]}'), { a: 1, b: [2, 3] });
  assert.deepEqual(extractJsonArray("[1,2,3]"), [1, 2, 3]);
});

test("4A 严格提取：剥离思考块与代码围栏", () => {
  assert.deepEqual(extractJsonObject('<think>推理{"x":9}</think>{"ok":true}'), { ok: true });
  assert.deepEqual(extractJsonObject('```json\n{"markdown":"你好"}\n```'), { markdown: "你好" });
  assert.deepEqual(extractJsonValue("前言如下：\n```\n[1,2]\n```\n后记"), [1, 2]);
});

test("4A 严格提取：前后杂文平衡截取（不取杂文括号）", () => {
  assert.deepEqual(extractJsonObject('说明（见附注）裁决如下 {"loser":"provider","n":2} 完毕'), { loser: "provider", n: 2 });
  assert.deepEqual(extractJsonValue('结果 [1,{"a":"b]c"},2] 结束'), [1, { a: "b]c" }, 2]);
});

test("4A 严格提取：坏 JSON 返回 null 不猜测修复", () => {
  assert.equal(extractJsonValue("{不是 JSON"), null);
  assert.equal(extractJsonValue(""), null);
  assert.equal(extractJsonValue(null), null);
  assert.equal(extractJsonObject("[1,2]"), null);
  assert.equal(extractJsonArray('{"a":1}'), null);
});
