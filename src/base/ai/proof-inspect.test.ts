import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MAX_STORED_IMAGE_CHARS,
  parseInspectProofResult,
  sanitizeInspectImages,
  sanitizeStoredProofImages,
} from "./proof-inspect.ts";

test("7B 存证图围栏：只收有界 dataURL，超限/非图/非串丢弃，上限 3", () => {
  const ok = "data:image/jpeg;base64," + "A".repeat(100);
  const tooBig = "data:image/jpeg;base64," + "A".repeat(MAX_STORED_IMAGE_CHARS);
  const out = sanitizeStoredProofImages([ok, tooBig, "https://x/y.jpg", 42, ok, ok, ok]);
  assert.equal(out.length, 3);
  assert.ok(out.every((s) => s === ok));
  assert.deepEqual(sanitizeStoredProofImages("nope"), []);
  assert.deepEqual(sanitizeStoredProofImages(undefined), []);
});

test("初检图片围栏与结果解析既有口径不回归", () => {
  assert.deepEqual(sanitizeInspectImages(["data:image/png;base64,AA", "x"]), ["data:image/png;base64,AA"]);
  const parsed = parseInspectProofResult(
    '{"verdictHint":"基本符合","matchedPoints":["对比照齐全"],"riskPoints":["细节模糊"]}',
  );
  assert.equal(parsed?.verdictHint, "基本符合");
  assert.equal(parseInspectProofResult("not json"), null);
});
