/**
 * 管家第 4 切片考卷：协办空间脱敏投影（PII 清洗零残余）、开关裁剪、
 * 真实战绩公式与全输出零禁用词/零象形符号。全部纯逻辑，不触 DB/网络。
 */
import { describe, expect, it } from "vitest";
import {
  buildSharedSpaceSnapshot,
  estimateHoursSaved,
  maskProviderLabel,
  stripPotentialPiiText,
} from "@/base/concierge/space-projector";

const BANNED = /资金池|奖池|基金|抽奖|返现|瓜分现金|护工|医疗护理/;
const EMOJI = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;
const UUID_LIKE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

describe("stripPotentialPiiText PII 清洗", () => {
  it("11 位手机号零残余", () => {
    const out = stripPotentialPiiText("联系电话 13812345678 上门");
    expect(out).not.toContain("13812345678");
    expect(out).not.toMatch(/1[3-9]\d{9}/);
  });

  it("身份证号格式串零残余", () => {
    const out = stripPotentialPiiText("证件 110101199001011234 已核");
    expect(out).not.toContain("110101199001011234");
    expect(out).not.toMatch(/\d{17}[\dXx]/);
  });

  it("具体门牌段（楼/单元/室）零残余", () => {
    const out = stripPotentialPiiText("住在3号楼2单元501室附近");
    expect(out).not.toContain("501");
    expect(out).not.toContain("号楼");
    expect(out).not.toContain("单元");
    const out2 = stripPotentialPiiText("门牌是302室");
    expect(out2).not.toContain("302");
  });

  it("图片 URL 与 UUID 零残余", () => {
    const out = stripPotentialPiiText("照片 https://example.com/cert/12345678.jpg 编号 3f8a1b2c-1234-4abc-9def-0123456789ab");
    expect(out).not.toContain("http");
    expect(out).not.toMatch(UUID_LIKE);
  });

  it("敏感词整词剔除且正常文本不受影响", () => {
    expect(stripPotentialPiiText("普通家庭保洁安排")).toBe("普通家庭保洁安排");
    expect(stripPotentialPiiText("")).toBe("");
    expect(stripPotentialPiiText(null as unknown as string)).toBe("");
  });
});

describe("maskProviderLabel", () => {
  it("空名兜底合规服务者，普通昵称首字加 **，已脱敏原样保留", () => {
    expect(maskProviderLabel("")).toBe("合规服务者");
    expect(maskProviderLabel("   ")).toBe("合规服务者");
    expect(maskProviderLabel("王师傅")).toBe("王**");
    expect(maskProviderLabel("王**")).toBe("王**");
  });

  it("混入手机号的名字先清洗再脱敏", () => {
    const out = maskProviderLabel("李师傅13812345678");
    expect(out).not.toContain("138");
  });
});

describe("buildSharedSpaceSnapshot", () => {
  const base = {
    title: "我们家的生活协办空间",
    butlerName: "小肥肥",
    settledCount: 3,
    activeGoalsCount: 3,
    safetyChecksVerifiedCount: 5,
    householdRulesCount: 4,
    scheduleItems: [
      {
        title: "家庭保洁 合同3f8a1b2c-1234-4abc-9def-0123456789ab",
        categoryName: "家政保洁",
        statusLabel: "履约进行中",
        providerLabel: "王师傅",
        badges: ["实名已核", "含安全简报", "广告徽章"],
        dateLabel: "2027-01-05T10:00:00",
      },
    ],
    upcomingGoals: [{ title: "每周保洁", categoryName: "家政保洁", dateLabel: "2027-01-12" }],
  };

  it("真实战绩公式：已结案*2 + 长期委托*0.5 向上取整一位小数", () => {
    const snap = buildSharedSpaceSnapshot(base);
    expect(snap.impactStats?.settledCount).toBe(3);
    expect(snap.impactStats?.estimatedHoursSaved).toBe(7.5);
    expect(snap.impactStats?.safetyChecksVerifiedCount).toBe(5);
    expect(snap.impactStats?.activeGoalsCount).toBe(3);
    expect(snap.impactStats?.householdRulesCount).toBe(4);
    expect(estimateHoursSaved(0, 0)).toBe(0);
    expect(estimateHoursSaved(1, 1)).toBe(2.5);
    expect(estimateHoursSaved(2, 1)).toBe(4.5);
  });

  it("include_* 开关关闭时对应模块为 null（裁剪而非空数组）", () => {
    const snap = buildSharedSpaceSnapshot({
      ...base,
      includeImpactStats: false,
      includeActiveProgress: false,
      includeUpcomingGoals: false,
    });
    expect(snap.impactStats).toBeNull();
    expect(snap.scheduleItems).toBeNull();
    expect(snap.upcomingGoals).toBeNull();
  });

  it("安排项：服务者脱敏、徽章白名单过滤、日期截断到日、UUID 不残留", () => {
    const snap = buildSharedSpaceSnapshot(base);
    const item = snap.scheduleItems?.[0];
    expect(item?.providerLabel).toBe("王**");
    expect(item?.badges).toEqual(["实名已核", "含安全简报"]);
    expect(item?.dateLabel).toBe("2027-01-05");
    expect(JSON.stringify(snap)).not.toMatch(UUID_LIKE);
  });

  it("isHouseholdMember 只透传布尔标记", () => {
    expect(buildSharedSpaceSnapshot({ ...base, isHouseholdMember: true }).isHouseholdMember).toBe(true);
    expect(buildSharedSpaceSnapshot(base).isHouseholdMember).toBe(false);
  });

  it("全部输出零禁用词、零象形符号、零 UUID 形态串", () => {
    const snap = buildSharedSpaceSnapshot({
      ...base,
      title: "家庭保洁与日常安排",
      scheduleItems: [{ title: "上门保洁", categoryName: "家政保洁", statusLabel: "进行中", providerLabel: "李师傅", badges: ["无犯罪核验"], dateLabel: "2027-02-01" }],
    });
    const text = JSON.stringify(snap);
    expect(text).not.toMatch(BANNED);
    expect(text).not.toMatch(EMOJI);
    expect(text).not.toMatch(UUID_LIKE);
  });

  it("标题为空时兜底默认标题，管家名截断保护", () => {
    const snap = buildSharedSpaceSnapshot({ title: "", butlerName: "13812345678" });
    expect(snap.title).toBe("我们家的生活协办空间");
    expect(snap.butlerName).not.toContain("138");
  });
});
