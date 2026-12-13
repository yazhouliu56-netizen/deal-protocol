import { describe, it, expect } from "vitest";
import { maskPublicArea, scrubSensitiveText } from "./public-area";

describe("maskPublicArea（模块2 大厅脱敏商圈）", () => {
  it("精确门牌被剥离，只剩小区/商圈级", () => {
    expect(maskPublicArea("幸福家园3号楼2单元802室")).toBe("幸福家园附近");
    expect(maskPublicArea("朝阳区国贸大厦3层3301室")).toBe("朝阳区国贸大厦附近");
    expect(maskPublicArea("望京SOHO 2单元1508")).not.toContain("1508");
    expect(maskPublicArea("望京SOHO 2单元1508")).not.toContain("2单元");
  });

  it("粗粒度输入原样补附近语义", () => {
    expect(maskPublicArea("国贸")).toBe("国贸附近");
    expect(maskPublicArea("朝阳区·国贸附近")).toBe("朝阳区·国贸附近");
    expect(maskPublicArea("")).toBe("附近区域");
    expect(maskPublicArea(null)).toBe("附近区域");
  });

  it("纯线上哨兵不被误伤", () => {
    expect(maskPublicArea("纯线上远程交付")).toBe("纯线上远程交付");
  });
});

describe("scrubSensitiveText（大厅文本擦洗）", () => {
  it("手机号与微信号抹除、门牌片段剥离", () => {
    const out = scrubSensitiveText("在幸福家园5栋1单元301室，电话13800138000，加微信abc12345聊");
    expect(out).not.toContain("13800138000");
    expect(out).not.toContain("abc12345");
    expect(out).not.toContain("301室");
    expect(out).not.toContain("5栋1单元");
    expect(out).toContain("幸福家园");
  });
});
