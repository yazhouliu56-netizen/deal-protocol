/**
 * UI 第 3 刀守卫考卷（源码层）：合同页吸顶条不再渲染重复跳转钮、情境主卡与四页签完整保留、
 * 大厅卡面预计到手与绩效窄条挂载在位。ContractWorkspace 无现成轻量挂载夹具（全页数据依赖重），
 * 以源码锚点守卫兜底真实渲染由 journey E2E 覆盖（contract-tab-* 点击路径）。
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const contractSrc = readFileSync(new URL("./ContractWorkspace.tsx", import.meta.url), "utf8");
const providerSrc = readFileSync(new URL("./ProviderView.tsx", import.meta.url), "utf8");

describe("合同页主操作收敛守卫", () => {
  it("吸顶条重复跳转钮已移除（contract-primary-action 不复存在）", () => {
    expect(contractSrc).not.toContain("contract-primary-action");
  });

  it("情境主卡唯一主引导保留", () => {
    expect(contractSrc).toContain('data-testid="contract-primary-card"');
    expect(contractSrc).toContain('data-testid="contract-primary-card-btn"');
    expect(contractSrc).toContain("setActiveTab(primarySituation.tab)");
  });

  it("四页签栏保留且移动端 2x2 网格", () => {
    expect(contractSrc).toContain("contract-tab-");
    expect(contractSrc).toContain("grid-cols-2");
    expect(contractSrc).toContain("sm:flex");
  });

  it("吸顶条保留状态徽与聊天快切", () => {
    expect(contractSrc).toContain('data-testid="contract-sticky-bar"');
    expect(contractSrc).toContain('data-testid="contract-sticky-chat"');
  });
});

describe("接单大厅卡面守卫", () => {
  it("卡面预计到手 testid 与下单人预算参考并存", () => {
    expect(providerSrc).toContain('data-testid="hall-net-preview"');
    expect(providerSrc).toContain("预计到手");
    expect(providerSrc).toContain("下单人预算");
  });

  it("区位兜底走 hallCardArea 且绩效窄条已挂载", () => {
    expect(providerSrc).toContain("hallCardArea(d, areaByProtocol)");
    expect(providerSrc).toContain("<HallPerfSprintStrip />");
  });
});
