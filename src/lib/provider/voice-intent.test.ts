import { describe, it, expect } from "vitest";
import { parseHallVoiceIntent } from "./voice-intent";

const CATS = ["同城跑腿", "家电维修", "家政保洁", "上门按摩", "看护陪诊"];

describe("parseHallVoiceIntent（模块10 大厅复杂意图）", () => {
  it("附近+类目+价格下限一次拆齐", () => {
    const r = parseHallVoiceIntent("找附近维修 200 元以上", CATS);
    expect(r.category).toBe("家电维修");
    expect(r.minPrice).toBe(200);
    expect(r.sortByDistance).toBe(true);
  });

  it("数字公里数 → 距离半径并排序", () => {
    const r = parseHallVoiceIntent("5公里内的保洁单", CATS);
    expect(r.distanceKm).toBe(5);
    expect(r.sortByDistance).toBe(true);
    expect(r.category).toBe("家政保洁");
  });

  it("纯线上单 → onlineOnly", () => {
    const r = parseHallVoiceIntent("纯线上单", CATS);
    expect(r.onlineOnly).toBe(true);
  });

  it("价格上限解析", () => {
    const r = parseHallVoiceIntent("100元以下的跑腿", CATS);
    expect(r.maxPrice).toBe(100);
    expect(r.category).toBe("同城跑腿");
  });

  it("无结构化意图时原样回落关键词", () => {
    const r = parseHallVoiceIntent("虾饺", CATS);
    expect(r.query).toBe("虾饺");
    expect(r.category).toBeUndefined();
    expect(r.minPrice).toBeUndefined();
  });
});
