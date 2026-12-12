/** 8A 退款人话分组考卷：责任方分两组、去重、删阶段 5 孤儿、按本单金额折算、同场景不自相矛盾。 */
import { describe, it, expect } from "vitest";
import { buildRefundGroups, renderRefundMarkdown } from "./refund-display";

// 老板截图里的 8 行原始规则（存量快照形态：无 faultParty）
const legacyRules = [
  { stage: 0, customerGets: "all" },
  { stage: 1, customerGets: "all" },
  { stage: 1, customerGets: "all", withinHours: 24 },
  { stage: 1, providerRatio: 1, providerMax: 30, customerGets: "rest", withinHours: 24 },
  { stage: 2, providerRatio: 0.2, providerMax: 20, customerGets: "rest" },
  { stage: 3, providerRatio: 0.5, customerGets: "rest" },
  { stage: 4, providerRatio: 1, customerGets: "rest" },
  { stage: 5, providerRatio: 0.5, customerGets: "rest" },
];

describe("buildRefundGroups", () => {
  it("旧 8 行归一为两组：阶段5丢弃、责任方分流、金额按 ¥100 折算", () => {
    const g = buildRefundGroups(legacyRules, 100);
    const all = [...g.customerFault, ...g.providerFault];
    expect(all.every((i) => i.stage <= 4)).toBe(true);
    // 服务方爽约组只应含「阶段1（24h内）全额退」
    expect(g.providerFault).toHaveLength(1);
    expect(g.providerFault[0].outcomeText).toBe("全额退回");
    expect(g.providerFault[0].withinHours).toBe(24);
    // 需求方违约组：¥30 封顶行实付 30（min(100%,¥30)），不再只写「100%」
    const capped = g.customerFault.find((i) => i.withinHours === 24);
    expect(capped?.outcomeText).toContain("封顶¥30");
    expect(capped?.outcomeText).toContain("实付约 ¥30");
    // 同一 (1,24h) 不再出现两行自相矛盾：provider 组那行是全退，customer 组那行是封顶赔付，分属两段
    expect(capped?.stageLabel).toBe("接单后、出发前");
  });

  it("去重：完全重复行只留一条", () => {
    const dup = [...legacyRules, ...legacyRules];
    const a = buildRefundGroups(dup, 100);
    const b = buildRefundGroups(legacyRules, 100);
    expect(a.customerFault.length).toBe(b.customerFault.length);
    expect(a.providerFault.length).toBe(b.providerFault.length);
  });

  it("无金额时不编造实付数", () => {
    const g = buildRefundGroups(legacyRules);
    const capped = g.customerFault.find((i) => i.withinHours === 24);
    expect(capped?.outcomeText).toContain("封顶¥30");
    expect(capped?.outcomeText).not.toContain("实付约");
  });

  it("Markdown 两段人话", () => {
    const md = renderRefundMarkdown(legacyRules, 1000);
    expect(md).toContain("若需求方取消/违约");
    expect(md).toContain("若服务方爽约/违约");
    expect(md).toContain("接单后、出发前");
    expect(md).not.toContain("阶段5");
    expect(md).not.toContain("阶段 5");
    expect(renderRefundMarkdown([])).toContain("平台标准规则");
  });
});
