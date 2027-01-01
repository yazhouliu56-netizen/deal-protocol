/**
 * 管家第 3 切片考卷：主动灵感生成（简报联动/周期复约/宠物档案/新手补位）、
 * 周期计算与 48h 防重窗口、长期委托意图识别。全部纯逻辑，不触 DB/LLM/网络。
 */
import { describe, expect, it } from "vitest";
import {
  buildConciergeIdeas,
  computeNextGoalRunAt,
  detectRecurringGoalIntent,
  formatGoalCycleKey,
  isGoalDueForProposal,
} from "@/base/concierge/proactive-engine";

const BANNED = /资金池|奖池|基金|抽奖|返现|瓜分现金|护工|医疗护理/;
const EMOJI = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;

describe("buildConciergeIdeas", () => {
  it("简报提到地面湿滑 → 适老防滑跟进卡居首", () => {
    const ideas = buildConciergeIdeas({
      briefingSummaries: ["服务方小结：浴室地面湿滑，建议铺防滑垫。"],
      now: "2027-02-01T09:00:00",
    });
    expect(ideas[0]?.sourceTag).toBe("简报跟进");
    expect(ideas[0]?.categoryId).toBe("aging_retrofit");
    expect(ideas[0]?.title).toContain("防滑");
  });

  it("简报提到复查 → 陪同就医跟进卡", () => {
    const ideas = buildConciergeIdeas({ briefingSummaries: ["下周要陪老人去医院复查。"], now: "2027-02-01T09:00:00" });
    expect(ideas.some((i) => i.categoryId === "care_companion" && i.sourceTag === "简报跟进")).toBe(true);
  });

  it("已结算超过 14 天且无长期委托覆盖 → 周期复约卡（带上次预算与服务者）", () => {
    const ideas = buildConciergeIdeas({
      recentSettled: [
        { category: "家政保洁", title: "家庭保洁", amountYuan: 260, providerName: "王师傅", settledAt: "2027-01-01T10:00:00", daysSince: 31 },
      ],
      now: "2027-02-01T09:00:00",
    });
    const rebook = ideas.find((i) => i.sourceTag === "周期复约");
    expect(rebook?.categoryId).toBe("housekeeping");
    expect(rebook?.canCreateGoal).toBe(true);
    expect(rebook?.suggestedDraft.budgetYuan).toBe(260);
    expect(rebook?.suggestedDraft.note).toContain("王师傅");
  });

  it("已有同品类长期委托时不重复推复约卡", () => {
    const ideas = buildConciergeIdeas({
      recentSettled: [{ category: "家政保洁", amountYuan: 200, settledAt: "2027-01-01T10:00:00", daysSince: 40 }],
      activeGoals: [{ category: "housekeeping", status: "active" }],
      now: "2027-02-01T09:00:00",
    });
    expect(ideas.some((i) => i.sourceTag === "周期复约")).toBe(false);
  });

  it("14 天内刚结案不推复约卡", () => {
    const ideas = buildConciergeIdeas({
      recentSettled: [{ category: "家政保洁", amountYuan: 200, settledAt: "2027-01-25T10:00:00", daysSince: 7 }],
      now: "2027-02-01T09:00:00",
    });
    expect(ideas.some((i) => i.sourceTag === "周期复约")).toBe(false);
  });

  it("家庭档案有宠物记录 → 宠物照看卡", () => {
    const ideas = buildConciergeIdeas({
      householdSummary: { pets: "橘猫一只，怕生" },
      now: "2027-02-01T09:00:00",
    });
    const pet = ideas.find((i) => i.categoryId === "pet_care");
    expect(pet?.sourceTag).toBe("家庭档案");
    expect(pet?.reason).toContain("宠物");
  });

  it("新手空输入 → 3–4 张跨品类不重复的生活精选卡且带参考价", () => {
    const ideas = buildConciergeIdeas({ now: "2027-02-01T09:00:00" });
    expect(ideas.length).toBeGreaterThanOrEqual(3);
    expect(ideas.length).toBeLessThanOrEqual(4);
    expect(new Set(ideas.map((i) => i.categoryId)).size).toBe(ideas.length);
    expect(ideas.every((i) => i.sourceTag === "生活精选")).toBe(true);
    expect(ideas.every((i) => i.estimatedRange.maxYuan >= i.estimatedRange.minYuan && i.estimatedRange.minYuan > 0)).toBe(true);
  });

  it("全部生成文本零禁用词、零象形符号", () => {
    const ideas = buildConciergeIdeas({
      householdSummary: { pets: "狗狗一条" },
      briefingSummaries: ["浴室湿滑，过道照明偏暗，下周复查。"],
      recentSettled: [{ category: "家政保洁", amountYuan: 200, providerName: "李师傅", settledAt: "2027-01-01T10:00:00", daysSince: 31 }],
      now: "2027-02-01T09:00:00",
    });
    const text = JSON.stringify(ideas);
    expect(text).not.toMatch(BANNED);
    expect(text).not.toMatch(EMOJI);
  });
});

describe("computeNextGoalRunAt / formatGoalCycleKey", () => {
  it("weekly +7 天并对齐目标星期（周五）", () => {
    const d = computeNextGoalRunAt({ cadence: "weekly", preferredWeekday: 5, fromDate: "2027-01-04T09:00:00" });
    expect(d.getDay()).toBe(5);
    expect(d.getDate()).toBe(15);
  });

  it("biweekly +14 天", () => {
    const d = computeNextGoalRunAt({ cadence: "biweekly", fromDate: "2027-01-04T09:00:00" });
    expect(d.getDate()).toBe(18);
  });

  it("monthly 月末钳制（1月31日 → 2月28日）", () => {
    const d = computeNextGoalRunAt({ cadence: "monthly", fromDate: "2027-01-31T09:00:00" });
    expect(d.getMonth()).toBe(1);
    expect(d.getDate()).toBe(28);
  });

  it("quarterly +3 个月", () => {
    const d = computeNextGoalRunAt({ cadence: "quarterly", fromDate: "2027-01-15T09:00:00" });
    expect(d.getMonth()).toBe(3);
    expect(d.getDate()).toBe(15);
  });

  it("周期键确定性：goal_due:{goalId}:{YYYY-MM-DD}", () => {
    expect(formatGoalCycleKey("g1", "2027-02-03T10:00:00")).toBe("goal_due:g1:2027-02-03");
    expect(formatGoalCycleKey("g1", "2027-02-03T23:59:00")).toBe("goal_due:g1:2027-02-03");
  });
});

describe("isGoalDueForProposal 48h 窗口与防重", () => {
  const now = new Date("2027-02-01T09:00:00");
  const in24h = new Date(now.getTime() + 24 * 3600_000).toISOString();
  const in72h = new Date(now.getTime() + 72 * 3600_000).toISOString();

  it("48h 窗口内 active 判定到期，窗口外不判定", () => {
    expect(isGoalDueForProposal({ id: "g1", status: "active", next_run_at: in24h, last_proposed_cycle: null }, now)).toBe(true);
    expect(isGoalDueForProposal({ id: "g1", status: "active", next_run_at: in72h, last_proposed_cycle: null }, now)).toBe(false);
  });

  it("已提案过本周期（last_proposed_cycle == 周期键）不再重复推", () => {
    const key = formatGoalCycleKey("g1", in24h);
    expect(isGoalDueForProposal({ id: "g1", status: "active", next_run_at: in24h, last_proposed_cycle: key }, now)).toBe(false);
  });

  it("paused 与无 next_run_at 不判定到期；逾期仍判定到期", () => {
    expect(isGoalDueForProposal({ id: "g1", status: "paused", next_run_at: in24h }, now)).toBe(false);
    expect(isGoalDueForProposal({ id: "g1", status: "active", next_run_at: null }, now)).toBe(false);
    expect(isGoalDueForProposal({ id: "g1", status: "active", next_run_at: "2027-01-01T09:00:00" }, now)).toBe(true);
  });
});

describe("detectRecurringGoalIntent", () => {
  it("每周五下午保洁 → weekly/周五/下午/家政保洁", () => {
    const hit = detectRecurringGoalIntent("以后每周五下午帮我做保洁，预算300左右");
    expect(hit?.cadence).toBe("weekly");
    expect(hit?.preferredWeekday).toBe(5);
    expect(hit?.preferredTimeSlot).toBe("下午");
    expect(hit?.category).toBe("housekeeping");
    expect(hit?.budgetYuan).toBe(300);
    expect(hit?.title).toContain("每周");
  });

  it("每两周上门喂猫 → biweekly + 宠物类目", () => {
    const hit = detectRecurringGoalIntent("每两周请人上门喂猫一次");
    expect(hit?.cadence).toBe("biweekly");
    expect(hit?.category).toBe("pet_care");
  });

  it("每月陪老人复查 → monthly + 看护陪诊类目", () => {
    const hit = detectRecurringGoalIntent("每月陪同就医复查一次");
    expect(hit?.cadence).toBe("monthly");
    expect(hit?.category).toBe("care_companion");
  });

  it("纯闲聊与无服务诉求的周期词回 null", () => {
    expect(detectRecurringGoalIntent("今天天气怎么样")).toBeNull();
    expect(detectRecurringGoalIntent("每周五都要开会")).toBeNull();
    expect(detectRecurringGoalIntent("帮我约一次保洁")).toBeNull();
  });
});
