/**
 * D-5 Phase E · 协议资产归位 Base 考卷（原 lib/protocol/registry.test.ts 平移转制）：
 * 三协议 ammo 投影契约锁定（注册面 / 7 态 17 转换 / 金额时机与 ammo 一致 /
 * 阶梯退款经 Base calcContractRefund 权威求值）。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { protocolRegistry, getProtocol, PROTOCOLS, resolveSlaPhases } from "./protocol-definitions.ts";
import { calcContractRefund } from "./contract-engine.ts";

test("三协议注册 + base 不对外注册 + PROTOCOLS/getProtocol 契约", () => {
  assert.deepEqual(Object.keys(PROTOCOLS).sort(), [
    "protocol_dating",
    "protocol_housekeeping",
    "protocol_meetup",
  ]);
  assert.equal(getProtocol("protocol_base"), undefined);
  assert.equal(getProtocol("protocol_housekeeping"), PROTOCOLS.protocol_housekeeping);
});

test("housekeeping 投影：7 态 17 转换 + 金额/时机与 ammo 一致", () => {
  const d = protocolRegistry.get("protocol_housekeeping")!;
  assert.deepEqual(
    d.states.map((s) => s.name),
    ["PENDING_HELD", "HELD", "COMPLETED", "DISPUTED", "CANCELLED", "SATISFACTION_HELD", "SETTLED"],
  );
  assert.equal(d.transitions.length, 17);
  assert.equal(d.serviceStages?.length, 6);
  assert.equal(d.funding.fees.platform_commission, 0.15);
  assert.equal(d.funding.fees.satisfaction_hold, 0.15);
  assert.equal(d.completion.autoTimeoutSeconds, 24 * 3600);
  // 3A+8A 合并语义：holographic 4 档 + BOOKED 自动 2 档优先，静态表补 (1,无时限) 一档 → 7（8A 删除阶段5孤儿）
  assert.equal(d.refundRules?.length, 7);
  // 退款计算权威在 Base 合同引擎：阶段 5 已无规则，回落阶段 4（IN_SERVICE 服务方 100%）
  assert.deepEqual(calcContractRefund(d, 5, 100), { provider: 100, customer: 0 });
  assert.deepEqual(calcContractRefund(d, 0, 100), { provider: 0, customer: 100 });
});

test("dating 投影：6 态 + commitment + companion 超时 2h", () => {
  const d = protocolRegistry.get("protocol_dating")!;
  assert.deepEqual(
    d.states.map((s) => s.name),
    ["PENDING", "HELD", "COMPLETED", "CANCELLED", "DISPUTED", "SETTLED"],
  );
  assert.equal(d.funding.mode, "commitment");
  assert.equal(d.completion.autoTimeoutSeconds, 2 * 3600);
  assert.match(JSON.stringify(d.refundRules?.[0]), /"stage":0/);
  assert.equal(d.refundRules?.[0].customerGets, "all");
});

test("meetup 投影：6h 超时 + 分账 0.88 → 佣金 0.12", () => {
  const d = protocolRegistry.get("protocol_meetup")!;
  assert.equal(d.completion.autoTimeoutSeconds, 6 * 3600);
  assert.ok(Math.abs(d.funding.fees.platform_commission - 0.12) < 1e-5);
  // meetup 双押金语义：3A 合并后 = holographic 2 档（0/4）+ BOOKED 自动 2 档 +
  // 静态表补缺 4 档（1/2/3/5）→ 8 档（投影覆盖同档：stage4 以弹药自带 0.7 退比为准）。
  assert.equal(d.refundRules?.length, 8);
});

test("SLA 弹药化投影：家政等值迁移 + 组局缺键回落默认底表（Microkernel 2.0 战役 1）", () => {
  // 家政显式声明 30min/60min（与退役前的全局硬编码等值）
  const hk = protocolRegistry.get("protocol_housekeeping")!;
  assert.deepEqual(resolveSlaPhases(hk), { ACCEPTED: 1800, DEPARTED: 3600 });
  // 组局只声明 ACCEPTED:900，DEPARTED 缺键逐键回落默认 3600
  const mu = protocolRegistry.get("protocol_meetup")!;
  const merged = resolveSlaPhases(mu);
  assert.equal(merged.ACCEPTED, 900);
  assert.equal(merged.DEPARTED, 3600);
});

test("resolveSlaPhases：未投影协议整体回落默认底表（纯函数）", () => {
  assert.deepEqual(resolveSlaPhases(undefined), { ACCEPTED: 1800, DEPARTED: 3600 });
  assert.deepEqual(resolveSlaPhases(getProtocol("protocol_base")), { ACCEPTED: 1800, DEPARTED: 3600 });
});

test("ADR-0021：仲裁签发策略随弹药投影（housekeeping 显式 / meetup 缺省回落）", () => {
  // 家政弹药 D7.5 显式声明 → 投影进 protocol_housekeeping.dispute.arbitration
  const hk = protocolRegistry.get("protocol_housekeeping")!;
  assert.deepEqual(hk.dispute.arbitration, {
    easyMaxAmount: 200,
    mediumMaxAmount: 500,
    autoConfidence: 0.85,
    advanceCompCapYuan: 500,
    appealWindowHours: 72,
  });
  // 组局弹药未声明 → undefined → resolver 回落通道推导/全局默认（零回归）
  const mu = protocolRegistry.get("protocol_meetup")!;
  assert.equal(mu.dispute.arbitration, undefined);
  assert.equal(mu.dispute.channels.green.maxAmount, 500);
});
