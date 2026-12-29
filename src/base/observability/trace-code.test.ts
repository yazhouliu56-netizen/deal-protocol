import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildTraceTags,
  CACHE_CLEAR_RELOAD_GUARD_KEY,
  classifyErrorName,
  isCacheOrChunkError,
  generateTraceCode,
  isValidTraceCode,
  parseTraceRefParam,
  sanitizeClientErrorInput,
  sanitizeRoutePath,
  toPublicTrace,
} from "./trace-code.ts";

test("短码格式：REF- + 8 位无歧义大写（避开 0/O/1/I/L/U），批量生成无一非法", () => {
  const seen = new Set<string>();
  for (let i = 0; i < 200; i++) {
    const code = generateTraceCode();
    assert.match(code, /^REF-[2-9A-HJ-KM-NP-TV-Z]{8}$/);
    assert.equal(/[01OILU]/.test(code.slice(4)), false);
    seen.add(code);
  }
  assert.ok(seen.size > 150, "短码应有足够随机分散度");
});

test("短码校验拒绝易混淆字符与畸形形态", () => {
  assert.equal(isValidTraceCode("REF-23456789"), true);
  assert.equal(isValidTraceCode("REF-2345678O"), false);
  assert.equal(isValidTraceCode("REF-2345678"), false);
  assert.equal(isValidTraceCode("ref-23456789"), false);
  assert.equal(isValidTraceCode(12345678), false);
  assert.equal(parseTraceRefParam("REF-ABCDEFGH"), "REF-ABCDEFGH");
  assert.equal(parseTraceRefParam("https://x/admin?ref=REF-ABCDEFGH&phone=13812345678"), "REF-ABCDEFGH");
  assert.equal(parseTraceRefParam("REF-00000000"), null);
});

test("路由脱敏：query 全剥、长 id/数字段替换、结构保留", () => {
  assert.equal(
    sanitizeRoutePath("/workspace/contracts/550e8400-e29b-41d4-a716-446655440000?phone=13812345678#top"),
    "/workspace/contracts/:id",
  );
  assert.equal(sanitizeRoutePath("/admin/disputes/123456"), "/admin/disputes/:id");
  assert.equal(sanitizeRoutePath("/boost/abc123XYZ9token"), "/boost/:id");
  assert.equal(sanitizeRoutePath("/workspace/orders"), "/workspace/orders");
  assert.equal(sanitizeRoutePath(undefined), "/");
  assert.equal(sanitizeRoutePath(""), "/");
});

test("错误分类名只留类名形态，message 原文不进载荷；digest 严格校验", () => {
  assert.equal(classifyErrorName(new TypeError("手机号13812345678泄露")), "TypeError");
  assert.equal(classifyErrorName({ name: "ChunkLoadError" }), "ChunkLoadError");
  assert.equal(classifyErrorName({ name: "boom 13812345678" }), "UnknownError");
  assert.equal(classifyErrorName(undefined), "UnknownError");
});

test("上报收口零 PII：姓名/手机/正文/message 等字段全丢弃，非法 ref 返回 null", () => {
  const clean = sanitizeClientErrorInput({
    ref: "REF-ABCDEFGH",
    route: "/workspace/contracts/abc-123?secret=1",
    digest: "d1a2b3c4",
    kind: "TypeError",
    source: "admin",
    message: "张三 13812345678 身份证110101199001011234 这是聊天正文",
    userName: "张三",
    phone: "13812345678",
  });
  assert.ok(clean);
  const tags = buildTraceTags(clean);
  assert.deepEqual(Object.keys(tags).sort(), ["digest", "kind", "ref", "route", "source"]);
  assert.equal(JSON.stringify(tags).includes("13812345678"), false);
  assert.equal(JSON.stringify(tags).includes("张三"), false);
  assert.equal(tags.ref, "REF-ABCDEFGH");
  assert.equal(sanitizeClientErrorInput({ ref: "bad", route: "/" }), null);
  assert.equal(sanitizeClientErrorInput(null), null);
});

test("后台行映射只透出白名单标签（未知标签不外泄）", () => {
  const row = toPublicTrace({
    id: 42,
    tags: { ref: "REF-ABCDEFGH", route: "/admin", kind: "Error", source: "global", phone: "13812345678" },
    created_at: "2026-12-28T10:00:00Z",
  });
  assert.deepEqual(row, {
    id: "42",
    ref: "REF-ABCDEFGH",
    route: "/admin",
    kind: "Error",
    source: "global",
    digest: null,
    at: "2026-12-28T10:00:00Z",
  });
});

test("缓存/chunk 类错误识别：factory/chunk/动态导入命中，普通错误不误判", () => {
  assert.equal(isCacheOrChunkError({ name: "Error", message: "Module factory is not available because of an HMR update" }), true);
  assert.equal(isCacheOrChunkError({ name: "ChunkLoadError", message: "Loading chunk 123 failed" }), true);
  assert.equal(isCacheOrChunkError({ message: "Failed to fetch dynamically imported module: /_next/static/chunk.js" }), true);
  assert.equal(isCacheOrChunkError({ name: "TypeError", message: "Cannot read properties of undefined" }), false);
  assert.equal(isCacheOrChunkError({}), false);
  assert.equal(CACHE_CLEAR_RELOAD_GUARD_KEY, "oto:cache-clear-reload");
});
