/** 10 批参考定价考卷：条件增减、依据可解释、低预算分级、地板拦截。 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyBudget, normalizeSevereWeather, suggestPrice } from "./suggest-price.ts";

test("看护：基础价 + 术后 +20% + 卧床 +50% 逐项叠加且依据可读", () => {
  const s = suggestPrice({
    category: "看护陪诊",
    guidedValues: { careType: "术后康复护理", patientInfo: "老人卧床不能自理" },
  });
  // 240 × 1.2 × 1.5 = 432 → round5 = 430
  assert.equal(s.recommendedYuan, 430);
  assert.ok(s.basis.some((b) => b.includes("基础")));
  assert.ok(s.basis.some((b) => b.includes("术后康复护理")));
  assert.ok(s.basis.some((b) => b.includes("卧床")));
  assert.ok(s.maxYuan >= s.recommendedYuan && s.minYuan < s.recommendedYuan);
});

test("第4A刀：养老陪伴/聊天陪伴专属价行（¥100/小时起，60 分钟基准等比）", () => {
  const elder = suggestPrice({ category: "养老陪伴", guidedValues: { duration: "60分钟" } });
  assert.equal(elder.recommendedYuan, 180);
  assert.ok(elder.basis[0].includes("养老陪伴（¥100/小时起）"), elder.basis[0]);
  const elder2h = suggestPrice({ category: "养老陪伴", guidedValues: { duration: "2小时" } });
  assert.equal(elder2h.recommendedYuan, 360);
  assert.ok(elder2h.basis.some((b) => b.includes("120 分钟（2 小时）")));
  const chat = suggestPrice({ category: "聊天陪伴", guidedValues: { duration: "60分钟" } });
  assert.equal(chat.recommendedYuan, 150);
  assert.ok(chat.basis[0].includes("聊天陪伴（¥100/小时起）"), chat.basis[0]);
});

test("跑腿：超重 +30% 与易碎备注；无条件时回落基础区间", () => {
  const plain = suggestPrice({ category: "同城跑腿", guidedValues: {} });
  assert.equal(plain.recommendedYuan, 45);
  const heavy = suggestPrice({
    category: "同城跑腿",
    guidedValues: { weight: "5kg以上", itemInfo: "易碎品" },
  });
  assert.equal(heavy.recommendedYuan, 60); // 45×1.3=58.5→round5=60
  assert.ok(heavy.basis.some((b) => b.includes("超重")));
});

test("装修：包工包料 ×1.8 与高敏 +25% 叠加", () => {
  const s = suggestPrice({
    category: "装修维修",
    guidedValues: { materials: "包工包料", highRiskWork: "涉及高压电工" },
  });
  assert.equal(s.recommendedYuan, 6750); // 3000×1.8×1.25
});

test("按摩时长等比：60 分钟基准 ¥160 → 360 分钟（6 小时）等比 6 倍", () => {
  const s60 = suggestPrice({ category: "上门按摩", guidedValues: { serviceItem: "全身推拿", duration: "60分钟" } });
  const s360 = suggestPrice({ category: "上门按摩", guidedValues: { serviceItem: "全身推拿", duration: "360" } });
  assert.ok(s360.recommendedYuan >= s60.recommendedYuan * 5, `${s360.recommendedYuan} vs ${s60.recommendedYuan}`);
  assert.ok(s360.basis.some((b) => b.includes("360 分钟（6 小时）")));
  // 纯数字 6（小时口径）与 6小时 文本同义
  const s6h = suggestPrice({ category: "上门按摩", guidedValues: { duration: "6小时" } });
  const sPure6 = suggestPrice({ category: "上门按摩", guidedValues: { duration: "6" } });
  assert.equal(sPure6.recommendedYuan, s6h.recommendedYuan);
});

test("合法附加交付要求实时涨价并逐条写明依据；未知条目按条聚合 +¥50", () => {
  const base = suggestPrice({ category: "上门按摩", guidedValues: { duration: "60分钟" } });
  const withKit = suggestPrice({
    category: "上门按摩",
    guidedValues: { duration: "60分钟" },
    extras: ["技师自带精油和毛巾", "需要加急上门"],
  });
  assert.ok(withKit.recommendedYuan > base.recommendedYuan);
  assert.ok(withKit.basis.some((b) => b.includes("自带耗材/精油")));
  const unknown = suggestPrice({
    category: "上门按摩",
    guidedValues: { duration: "60分钟" },
    extras: ["完工后帮忙把房间整理干净"],
  });
  assert.ok(unknown.basis.some((b) => b.includes("额外交付要求（1项）：+¥50")));
  assert.equal(unknown.recommendedYuan, base.recommendedYuan + 50);
});

test("违规附加要求不参与计价（绝不为违规内容上浮价格）", () => {
  const base = suggestPrice({ category: "上门按摩", guidedValues: { duration: "60分钟" } });
  const bad = suggestPrice({
    category: "上门按摩",
    guidedValues: { duration: "60分钟" },
    extras: ["要求穿特殊丝袜服务", "限20岁以下年轻女性"],
  });
  assert.equal(bad.recommendedYuan, base.recommendedYuan);
  assert.ok(!bad.basis.some((b) => b.includes("额外交付要求")));
});

test("模块9 模板基准优先：数据库改价后建议价与地板同步（配置即生效）", () => {
  const s = suggestPrice({
    category: "同城跑腿",
    templateBase: { min: 90, max: 160, rec: 100, floorYuan: 48, label: "同城跑腿" },
  });
  assert.equal(s.recommendedYuan, 100);
  assert.equal(s.floorYuan, 50); // 模板地板 48 经 round5 只上不下，永不跌破
  assert.ok(s.basis.some((b) => b.includes("基础同城跑腿 ¥100")));
});

test("模块9 时空因子：夜间/周末/城市/距离/风险逐项涨价且依据透明", () => {
  const base = suggestPrice({ category: "上门按摩", guidedValues: { duration: "60分钟" } });
  const night = suggestPrice({ category: "上门按摩", guidedValues: { duration: "60分钟" }, isNight: true, isWeekendOrHoliday: true });
  assert.ok(night.recommendedYuan > base.recommendedYuan);
  assert.ok(night.basis.some((b) => b.includes("夜间服务")));
  const city = suggestPrice({ category: "上门按摩", guidedValues: { duration: "60分钟" }, cityTier: "tier1" });
  assert.ok(city.recommendedYuan > base.recommendedYuan);
  const dist = suggestPrice({ category: "上门按摩", guidedValues: { duration: "60分钟" }, distanceKm: 25 });
  assert.ok(dist.recommendedYuan > base.recommendedYuan && dist.basis.some((b) => b.includes("25 公里")));
  const risk = suggestPrice({ category: "上门按摩", guidedValues: { duration: "60分钟" }, riskTier: "R3" });
  assert.ok(risk.recommendedYuan > base.recommendedYuan && risk.basis.some((b) => b.includes("高敏")));
  const online = suggestPrice({ category: "上门按摩", guidedValues: { duration: "60分钟" }, distanceKm: 0 });
  assert.equal(online.recommendedYuan, base.recommendedYuan);
});

test("模块9 情绪价值三档：标准舒适/资深口碑/专属定制在地板之上递增", () => {
  const s = suggestPrice({
    category: "上门按摩",
    valueType: "experiential",
    guidedValues: { duration: "60分钟" },
    templateTiers: { comfort: 160, premium: 220, bespoke: 320 },
  });
  assert.ok(s.experientialTiers);
  assert.ok(s.experientialTiers!.comfort >= s.floorYuan);
  assert.ok(s.experientialTiers!.premium > s.experientialTiers!.comfort);
  assert.ok(s.experientialTiers!.bespoke > s.experientialTiers!.premium);
  const fn = suggestPrice({ category: "同城跑腿" });
  assert.equal(fn.experientialTiers, undefined);
});

test("模块9 历史成交校准：样本达标时建议价向中位靠拢并给出参考文案", () => {
  const s = suggestPrice({
    category: "上门按摩",
    marketCalibration: { p25: 240, p50: 300, p75: 360, n: 12 },
  });
  assert.ok(s.marketNote?.includes("240"));
  assert.ok(s.marketNote?.includes("12 单"));
  assert.ok(s.basis.some((b) => b.includes("同类成交参考")));
});

test("批19A 品质溢价：无模板时推荐价 = 实时市场参考 ×1.10 且明细拆清两行", () => {
  const s = suggestPrice({
    category: "上门按摩",
    marketCalibration: { p25: 240, p50: 300, p75: 360, n: 12, marketYuan: 330, flowUplift: 1.1, source: "contracts" },
  });
  assert.equal(s.marketReferenceYuan, 330);
  assert.equal(s.qualityPremiumYuan, 35); // round5(330×0.1)=35
  assert.equal(s.recommendedYuan, 365); // round5(330×1.1)=365
  assert.ok(s.basis.some((b) => b.includes("实时市场参考 ¥330")));
  assert.ok(s.basis.some((b) => b.includes("流拍率偏高")));
  assert.ok(s.basis.some((b) => b.includes("平台品质保障标准 +10%")));
  assert.ok(s.basis.some((b) => b.includes("实名持证核验")));
});

test("批19A 模板价仍为权威：有模板时校准只展示不移动推荐价", () => {
  const s = suggestPrice({
    category: "上门按摩",
    templateBase: { min: 100, max: 300, rec: 200, label: "上门按摩" },
    marketCalibration: { p25: 240, p50: 300, p75: 360, n: 12, marketYuan: 300, source: "contracts" },
  });
  assert.equal(s.recommendedYuan, 200);
  assert.ok(s.basis.some((b) => b.includes("模板标准价")));
});

test("批19A 恶劣天气：+20% 出勤补贴透明追加且全额归服务方，地板不抬升", () => {
  const plain = suggestPrice({ category: "同城跑腿" });
  const storm = suggestPrice({ category: "同城跑腿", weatherSeverity: "暴雨" });
  assert.equal(storm.weatherLabel, "暴雨");
  assert.equal(storm.weatherSubsidyYuan, 10); // round5(45×0.2)=10
  assert.equal(storm.recommendedYuan, 55); // round5(45×1.2)=55
  assert.equal(storm.floorYuan, plain.floorYuan);
  assert.ok(storm.basis.some((b) => b.includes("恶劣天气出勤补贴 +20%")));
  assert.ok(storm.basis.some((b) => b.includes("全额归出勤服务方")));
  assert.equal(normalizeSevereWeather("typhoon"), "台风");
  assert.equal(normalizeSevereWeather("暴雪"), "暴雪");
  assert.equal(normalizeSevereWeather("晴天"), null);
  assert.equal(normalizeSevereWeather(true), "恶劣天气");
});

test("低预算分级：地板下拦截、地板上低价预警、充裕柔和提示", () => {
  const s = suggestPrice({ category: "看护陪诊", guidedValues: {} });
  assert.equal(classifyBudget(s.floorYuan - 1, s).kind, "belowFloor");
  assert.equal(classifyBudget(Math.floor(s.minYuan * 0.5), s).kind, "belowRange");
  assert.equal(classifyBudget(s.maxYuan * 2, s).kind, "aboveRange");
  assert.equal(classifyBudget(s.recommendedYuan, s).kind, "ok");
  assert.equal(classifyBudget(0, s).kind, "ok");
});
