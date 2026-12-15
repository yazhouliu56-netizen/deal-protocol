/**
 * 批14 新手 3 步上手清单纯逻辑：实名 → 首单/技能 → 熟人（收藏或首单合同）。
 * 全部完成后由组件收拢为完成条；判定口径与组件、单测共用同一函数。
 */
export interface OnboardingState {
  verified: boolean;
  hasDemand: boolean;
  hasContract: boolean;
  hasSkill: boolean;
  hasFavorite: boolean;
}

export interface OnboardingStep {
  key: "verify" | "first-action" | "trust";
  label: string;
  desc: string;
  href: string;
  done: boolean;
}

export function computeOnboardingSteps(s: OnboardingState): OnboardingStep[] {
  return [
    {
      key: "verify",
      label: "完成实名认证",
      desc: "实名认证后才能担保付款与接单，约 2 分钟",
      href: "/verification",
      done: s.verified,
    },
    {
      key: "first-action",
      label: "发布第一单或开通技能",
      desc: "需求方发一单试试，服务方完善技能档案开启接单",
      href: "/workspace/skills",
      done: s.hasDemand || s.hasSkill || s.hasContract,
    },
    {
      key: "trust",
      label: "收藏一位信赖的服务方",
      desc: "完成首单后收藏老熟人，下次定向复约更快",
      href: "/",
      done: s.hasFavorite || s.hasContract,
    },
  ];
}

export function allOnboardingDone(steps: OnboardingStep[]): boolean {
  return steps.length > 0 && steps.every((s) => s.done);
}
