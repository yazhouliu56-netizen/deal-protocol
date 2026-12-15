import { describe, expect, it } from "vitest";
import { allOnboardingDone, computeOnboardingSteps } from "./onboarding";

describe("批14 新手清单纯逻辑", () => {
  it("新用户三步全未完成", () => {
    const steps = computeOnboardingSteps({
      verified: false, hasDemand: false, hasContract: false, hasSkill: false, hasFavorite: false,
    });
    expect(steps.map((s) => s.done)).toEqual([false, false, false]);
    expect(allOnboardingDone(steps)).toBe(false);
  });

  it("实名+发单+收藏后全部完成（可收拢）", () => {
    const steps = computeOnboardingSteps({
      verified: true, hasDemand: true, hasContract: false, hasSkill: false, hasFavorite: true,
    });
    expect(allOnboardingDone(steps)).toBe(true);
  });

  it("首单合同可同时点亮后两步", () => {
    const steps = computeOnboardingSteps({
      verified: true, hasDemand: false, hasContract: true, hasSkill: false, hasFavorite: false,
    });
    expect(steps.map((s) => s.done)).toEqual([true, true, true]);
  });
});
