/**
 * 批18 分级徽章评定（防信息迷雾侧漏的结构保证）：
 * 入参只允许已生效批次快照聚合（snapshotReviewCount/Avg）、公开完成单数、公开实名/证照状态、公开质保履约率——
 * 本函数签名里根本不存在内部 credit_score，徽章升降不可能随单笔评价实时变化（须等下一批次快照生效）。
 */
export type BadgeTierKey = "rookie" | "certified" | "popular" | "gold";

export interface BadgeTier {
  key: BadgeTierKey;
  label: string;
}

export interface BadgeInputs {
  verified: boolean;
  /** 公开审核通过资质（skills_gate=OPEN 或 ADMIN_APPROVED 证书计数>0，皆公开信号）。 */
  certApproved: boolean;
  /** 已生效展示批次快照的累计评价数（无快照为 null）。 */
  snapshotReviewCount: number | null;
  /** 已生效展示批次快照的累计均分（无快照为 null）。 */
  snapshotAvg: number | null;
  completedAsProvider: number;
  completionRate: number;
}

const LABELS: Record<BadgeTierKey, string> = {
  rookie: "实名认证新人",
  certified: "持证专业师傅",
  popular: "口碑达人",
  gold: "金牌服务者",
};

export function evaluateBadgeTier(input: BadgeInputs): BadgeTier | null {
  if (!input.verified) return null;
  const snapCount = input.snapshotReviewCount ?? 0;
  const snapAvg = input.snapshotAvg ?? 0;
  let key: BadgeTierKey;
  if (snapCount >= 20 && snapAvg >= 4.5 && input.completionRate >= 90) key = "gold";
  else if (snapCount >= 5 && snapAvg >= 4.0) key = "popular";
  else if (input.certApproved) key = "certified";
  else key = "rookie";
  return { key, label: LABELS[key] };
}

/** 冷启动区可见条件：无已生效快照，或快照评价数未满 5（评价墙未展示时以替代信号撑信任）。 */
export function isColdStart(snapshotReviewCount: number | null): boolean {
  return snapshotReviewCount == null || snapshotReviewCount < 5;
}
