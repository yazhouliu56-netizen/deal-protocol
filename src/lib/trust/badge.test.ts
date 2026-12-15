import { describe, expect, it } from "vitest";
import { evaluateBadgeTier, isColdStart, type BadgeInputs } from "./badge";
import { averageDimension, cleanDimensionRating, cleanGearList, cleanPortfolioItems } from "../profile/portfolio";

const base: BadgeInputs = {
  verified: true,
  certApproved: false,
  snapshotReviewCount: null,
  snapshotAvg: null,
  completedAsProvider: 0,
  completionRate: 0,
};

describe("批18 分级徽章（防信息迷雾侧漏）", () => {
  it("四级递进只认快照聚合与公开信号", () => {
    expect(evaluateBadgeTier(base)?.key).toBe("rookie");
    expect(evaluateBadgeTier({ ...base, certApproved: true })?.key).toBe("certified");
    expect(
      evaluateBadgeTier({ ...base, certApproved: true, snapshotReviewCount: 6, snapshotAvg: 4.2 })?.key,
    ).toBe("popular");
    expect(
      evaluateBadgeTier({ ...base, snapshotReviewCount: 25, snapshotAvg: 4.8, completionRate: 95 })?.key,
    ).toBe("gold");
    expect(evaluateBadgeTier({ ...base, verified: false })).toBeNull();
  });

  it("无快照时实时口碑不参与评定（结构防侧漏：入参无信用分字段）", () => {
    // 构造「内部信用再高」场景：函数入参根本不接受 credit_score，徽章只能停在公开信号档
    const tier = evaluateBadgeTier({ ...base, certApproved: false, snapshotReviewCount: null, snapshotAvg: null });
    expect(tier?.key).toBe("rookie");
    // 快照未满 5 不得升口碑达人（哪怕均分 5.0）
    expect(evaluateBadgeTier({ ...base, snapshotReviewCount: 4, snapshotAvg: 5 })?.key).toBe("rookie");
  });

  it("冷启动判定：无快照或 <5 条", () => {
    expect(isColdStart(null)).toBe(true);
    expect(isColdStart(4)).toBe(true);
    expect(isColdStart(5)).toBe(false);
  });
});

describe("批18 装备/作品清洗与三维聚合", () => {
  it("装备去重截断至10项、单项30字", () => {
    const out = cleanGearList([" 电钻 ", "电钻", "", "x".repeat(40), 123, ...Array.from({ length: 12 }, (_, i) => `装备${i}`)] as unknown[]);
    expect(out[0]).toBe("电钻");
    expect(out).toHaveLength(10);
    expect(new Set(out).size).toBe(out.length);
  });

  it("作品仅收图片形态并截断6条与说明60字", () => {
    const out = cleanPortfolioItems([
      { url: "data:image/png;base64,AAA", caption: "完工图".repeat(30) },
      { url: "javascript:alert(1)", caption: "坏" },
      { url: "https://example.com/a.jpg", caption: "案例" },
      ...Array.from({ length: 6 }, (_, i) => ({ url: `https://example.com/${i}.jpg`, caption: `${i}` })),
    ]);
    expect(out).toHaveLength(6);
    expect(out[0].caption.length).toBeLessThanOrEqual(60);
    expect(out.some((o) => o.url.startsWith("javascript"))).toBe(false);
  });

  it("三维分项校验与均值（只认有值行）", () => {
    expect(cleanDimensionRating(5)).toBe(5);
    expect(cleanDimensionRating(0)).toBeNull();
    expect(cleanDimensionRating(6)).toBeNull();
    expect(cleanDimensionRating("3")).toBe(3);
    expect(averageDimension([5, 4, null, undefined])).toBe(4.5);
    expect(averageDimension([null, undefined])).toBeNull();
  });
});
