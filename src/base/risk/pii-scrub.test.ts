import { test } from "node:test";
import assert from "node:assert/strict";
import { maskAddressToDistrict, scrubPiiForModel } from "./pii-scrub.ts";

test("手机号/身份证整段占位（多号全替，非部分掩码）", () => {
  const out = scrubPiiForModel("电话13812345678，备用 139-8765-4321，身份证110101199001011234");
  assert.equal(out.includes("13812345678"), false);
  assert.equal(out.includes("139"), false);
  assert.equal(out.includes("110101199001011234"), false);
  assert.equal(out.match(/\[手机号已脱敏\]/g)?.length, 2);
  assert.ok(out.includes("[身份证已脱敏]"));
});

test("姓名：标签值与自述句式脱敏，停用词不误伤", () => {
  const out = scrubPiiForModel("需求方：张三\n服务方：李四\n我叫王五，请帮我找保洁。我是客户。");
  assert.equal(out.includes("张三"), false);
  assert.equal(out.includes("李四"), false);
  assert.equal(out.includes("王五"), false);
  assert.ok(out.includes("需求方：[已脱敏称谓]"));
  assert.ok(out.includes("我是客户"));
});

test("已知姓名精确替换（合同甲方/乙方口径）", () => {
  const out = scrubPiiForModel("张三向李四下单，联系人电话13812345678", [
    { value: "张三", placeholder: "甲方" },
    { value: "李四", placeholder: "乙方" },
  ]);
  assert.equal(out.includes("张三"), false);
  assert.equal(out.includes("李四"), false);
  assert.ok(out.includes("甲方"));
  assert.ok(out.includes("乙方"));
});

test("门牌：仅留区县/商圈/街道，剥离楼栋塔号房号", () => {
  assert.equal(maskAddressToDistrict("望京SOHO T2 1508"), "望京SOHO");
  const a = maskAddressToDistrict("北京市朝阳区望京街10号院3号楼1508室");
  assert.ok(a.includes("朝阳区"));
  assert.ok(a.includes("望京街"));
  assert.equal(a.includes("1508"), false);
  assert.equal(a.includes("10号"), false);
  const b = scrubPiiForModel("送到国贸A座1508室，精确地址（仅履约可见）：望京SOHO T2 1508");
  assert.equal(b.includes("1508"), false);
  assert.equal(b.includes("T2"), false);
  assert.ok(b.includes("望京SOHO"));
  assert.ok(b.includes("国贸"));
});

test("chat 式系统提示拼接后入模文本零明文（名称/手机/门牌）", () => {
  const prompt = `- 名称：王五\n- 电话：13812345678\n- 地址：北京市朝阳区望京街10号院3号楼1508室`;
  const out = scrubPiiForModel(prompt);
  assert.equal(out.includes("王五"), false);
  assert.equal(out.includes("13812345678"), false);
  assert.equal(out.includes("1508"), false);
  assert.equal(out.includes("3号楼"), false);
});

test("降级：非字符串回空串，空串原样", () => {
  assert.equal(scrubPiiForModel(null as unknown as string), "");
  assert.equal(scrubPiiForModel(""), "");
  assert.equal(scrubPiiForModel("普通文本无敏感信息"), "普通文本无敏感信息");
});
