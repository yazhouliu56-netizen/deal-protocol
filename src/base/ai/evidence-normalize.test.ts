import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeEvidence, normalizeEvidenceText } from "./evidence-normalize.ts";

test("字符串证据：trim 直通，空/无证据归一为空", () => {
  assert.equal(normalizeEvidenceText("  未交付，有照片  "), "未交付，有照片");
  assert.equal(normalizeEvidenceText(""), "");
  assert.equal(normalizeEvidenceText("无证据"), "");
  assert.equal(normalizeEvidenceText(null), "");
  assert.equal(normalizeEvidenceText(undefined), "");
});

test("对象 {text, photos}：提取文本 + 图片计数，杜绝 [object Object]", () => {
  const out = normalizeEvidenceText({ text: "已按时交付", photos: ["a.jpg", "b.jpg"] });
  assert.equal(out, "已按时交付（图片凭证 2 张）");
  assert.ok(!out.includes("[object Object]"));
  const n = normalizeEvidence({ content: "完工图在此", images: ["x.jpg"] });
  assert.equal(n.text, "完工图在此");
  assert.equal(n.photoCount, 1);
});

test("数组：逐项归一拼接并汇总图片数", () => {
  const out = normalizeEvidenceText(["第一条陈述", { text: "第二条", photos: ["p.jpg"] }]);
  assert.equal(out, "第一条陈述；第二条（图片凭证 1 张）");
});

test("PII 脱敏：手机号/身份证/银行卡掩码，原文零残留", () => {
  const out = normalizeEvidenceText(
    "联系电话13800138000，身份证110101199001011234，银行卡6222021234567890123均不要泄漏",
  );
  assert.ok(!out.includes("13800138000"), out);
  assert.ok(!out.includes("110101199001011234"), out);
  assert.ok(!out.includes("6222021234567890123"), out);
  assert.ok(out.includes("138****8000"), out);
  assert.ok(out.includes("1101********1234"), out);
  assert.ok(out.includes("6222********0123"), out);
});

test("长度截断：超长文本被限长且不撑爆提示词", () => {
  const long = "证据陈述".repeat(500); // 2000 字
  const out = normalizeEvidenceText(long);
  assert.ok(out.length <= 801, `len=${out.length}`);
  assert.ok(out.startsWith("证据陈述"));
  const custom = normalizeEvidenceText(long, { maxChars: 50 });
  assert.ok(custom.length <= 51, `len=${custom.length}`);
});

test("未知对象安全兜底为空串（不抛、不出 [object Object]）", () => {
  assert.equal(normalizeEvidenceText({ foo: "bar" }), "");
  assert.equal(normalizeEvidenceText({}), "");
  assert.equal(normalizeEvidenceText(12345), "12345");
});
