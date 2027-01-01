/**
 * 共享协办空间脱敏投影纯核（第 4 切片）：强白名单构造公开快照 + 真实战绩确定性换算。
 * 纯 TS：仅依赖同层 proactive-engine 的擦洗函数，零 IO/零框架面。
 * 红线：输出绝不含门牌、真实姓名、手机号、证件 URL、用户 UUID 或合同原始 UUID。
 */
import { scrubProactiveText } from "./proactive-engine";

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

/** 清洗可能混入描述的 PII：URL、11 位手机号、身份证串、具体门牌段、UUID 与敏感词全部剔除。 */
export function stripPotentialPiiText(text: unknown): string {
  let s = typeof text === "string" ? text : "";
  s = s.replace(/https?:\/\/\S+/g, "");
  s = s.replace(UUID_RE, "");
  s = s.replace(/1[3-9]\d{9}/g, "");
  s = s.replace(/\d{17}[\dXx]/g, "").replace(/\d{15}(?!\d)/g, "");
  s = s.replace(/[^\s，。,、；;：:]{0,24}?\d+\s*(?:号楼|幢|栋)\s*\d+\s*(?:单元|号门)?\s*\d+\s*(?:室|户|号)?/g, "");
  s = s.replace(/\d+\s*(?:单元|楼层)\s*\d+\s*(?:室|户|号)?/g, "");
  s = s.replace(/\d{2,6}\s*室/g, "");
  s = s.replace(/[^\s，。,、；;：:]{0,16}小区[^\s，。,、；;：:]*/g, "");
  s = s.replace(/门牌[^\s，。,、；;：:]*/g, "");
  s = scrubProactiveText(s);
  return s.replace(/\s+/g, " ").trim().slice(0, 120);
}

/** 安全脱敏服务者展示名：已含 ** 直接保留，否则首字 + **；非空兜底「合规服务者」。 */
export function maskProviderLabel(displayName: unknown): string {
  const clean = stripPotentialPiiText(displayName);
  if (!clean) return "合规服务者";
  if (clean.includes("**")) return clean.slice(0, 24);
  const first = Array.from(clean)[0] ?? "";
  return first ? `${first}**` : "合规服务者";
}

export interface PublicImpactStats {
  settledCount: number;
  estimatedHoursSaved: number;
  safetyChecksVerifiedCount: number;
  activeGoalsCount: number;
  householdRulesCount: number;
}

export interface PublicScheduleItem {
  title: string;
  categoryName: string;
  statusLabel: string;
  providerLabel: string;
  badges: string[];
  dateLabel: string | null;
}

export interface PublicGoalItem {
  title: string;
  categoryName: string;
  dateLabel: string | null;
}

export interface PublicSharedSpaceSnapshot {
  title: string;
  butlerName: string;
  impactStats: PublicImpactStats | null;
  scheduleItems: PublicScheduleItem[] | null;
  upcomingGoals: PublicGoalItem[] | null;
  isHouseholdMember: boolean;
}

export interface SpaceScheduleRaw {
  title?: string | null;
  categoryName?: string | null;
  statusLabel?: string | null;
  providerLabel?: string | null;
  badges?: string[];
  dateLabel?: string | null;
}

export interface SpaceGoalRaw {
  title?: string | null;
  categoryName?: string | null;
  dateLabel?: string | null;
}

export interface BuildSnapshotInput {
  title?: string | null;
  butlerName?: string | null;
  includeUpcomingGoals?: boolean;
  includeActiveProgress?: boolean;
  includeImpactStats?: boolean;
  settledCount?: number;
  activeGoalsCount?: number;
  safetyChecksVerifiedCount?: number;
  householdRulesCount?: number;
  scheduleItems?: SpaceScheduleRaw[];
  upcomingGoals?: SpaceGoalRaw[];
  isHouseholdMember?: boolean;
}

const ALLOWED_BADGES = new Set(["实名已核", "无犯罪核验", "含安全简报"]);

function nonNegInt(v: unknown): number {
  const n = typeof v === "number" && Number.isFinite(v) ? v : 0;
  return Math.max(0, Math.floor(n));
}

function dateLabelOf(v: unknown): string | null {
  return typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null;
}

/** 确定性保守换算：settledCount * 2 + activeGoalsCount * 0.5，向上取整到一位小数。 */
export function estimateHoursSaved(settledCount: number, activeGoalsCount: number): number {
  const raw = nonNegInt(settledCount) * 2 + nonNegInt(activeGoalsCount) * 0.5;
  return Math.ceil(raw * 10) / 10;
}

/**
 * 强白名单构造公开快照：按 include_* 开关裁剪模块（关则为 null），
 * 所有文本经 PII 清洗后才入 DTO；仅接收服务端汇总的真实计数，绝不伪造。
 */
export function buildSharedSpaceSnapshot(input: BuildSnapshotInput): PublicSharedSpaceSnapshot {
  const settledCount = nonNegInt(input.settledCount);
  const activeGoalsCount = nonNegInt(input.activeGoalsCount);
  const impactStats: PublicImpactStats | null = input.includeImpactStats === false
    ? null
    : {
        settledCount,
        estimatedHoursSaved: estimateHoursSaved(settledCount, activeGoalsCount),
        safetyChecksVerifiedCount: nonNegInt(input.safetyChecksVerifiedCount),
        activeGoalsCount,
        householdRulesCount: nonNegInt(input.householdRulesCount),
      };

  const scheduleItems: PublicScheduleItem[] | null = input.includeActiveProgress === false
    ? null
    : (input.scheduleItems ?? []).slice(0, 6).map((r) => {
        const categoryName = stripPotentialPiiText(r.categoryName) || "生活服务";
        return {
          title: stripPotentialPiiText(r.title) || categoryName,
          categoryName,
          statusLabel: stripPotentialPiiText(r.statusLabel) || "进行中",
          providerLabel: maskProviderLabel(r.providerLabel),
          badges: (r.badges ?? []).filter((b) => ALLOWED_BADGES.has(b)).slice(0, 3),
          dateLabel: dateLabelOf(r.dateLabel),
        };
      });

  const upcomingGoals: PublicGoalItem[] | null = input.includeUpcomingGoals === false
    ? null
    : (input.upcomingGoals ?? []).slice(0, 4).map((r) => {
        const categoryName = stripPotentialPiiText(r.categoryName) || "生活服务";
        return {
          title: stripPotentialPiiText(r.title) || categoryName,
          categoryName,
          dateLabel: dateLabelOf(r.dateLabel),
        };
      });

  return {
    title: stripPotentialPiiText(input.title) || "我们家的生活协办空间",
    butlerName: (stripPotentialPiiText(input.butlerName) || "小肥肥").slice(0, 12),
    impactStats,
    scheduleItems,
    upcomingGoals,
    isHouseholdMember: input.isHouseholdMember === true,
  };
}
