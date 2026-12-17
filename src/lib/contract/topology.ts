/**
 * 批19C 多席位契约拓扑纯口径（默认 1:1 全兼容）：
 * - one_to_many：1 买家 × N 服务方，各占一席且每席位独立合同（金额=本席份额），
 *   沿既有合同生命周期逐席位验收/放款互不连坐；
 * - many_to_one / many_to_many：枚举预留（AA 凑齐/未满退款尚未接线，发单入口不提供）；
 * - buddy_meetup：0 佣金互助搭子局，守约金 ¥1~¥5、双方签到后全额退回（爽约没收未接线）。
 */
export type TopologyMode = "one_to_one" | "one_to_many" | "many_to_one" | "many_to_many" | "buddy_meetup";

export const TOPOLOGY_MODES: TopologyMode[] = ["one_to_one", "one_to_many", "many_to_one", "many_to_many", "buddy_meetup"];

export function normalizeTopologyMode(v: unknown): TopologyMode {
  return typeof v === "string" && (TOPOLOGY_MODES as string[]).includes(v) ? (v as TopologyMode) : "one_to_one";
}

export function clampSlots(v: unknown, fallback = 1, max = 20): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(1, Math.floor(n)));
}

export function round2(n: number): number {
  return Math.round((Number.isFinite(n) ? n : 0) * 100) / 100;
}

/** 每席位金额（元）：总额与席位拆解分开结算——金额在分位取整、余数归首席保总和。 */
export function splitShareAmounts(totalYuan: number, slots: number): number[] {
  const total = round2(totalYuan);
  const n = Math.max(1, Math.floor(slots) || 1);
  const totalCents = Math.round(total * 100);
  const base = Math.floor(totalCents / n);
  const rem = totalCents - base * n;
  return Array.from({ length: n }, (_, i) => (base + (i === 0 ? rem : 0)) / 100);
}

export function buddyDepositYuan(amountYuan: unknown): number {
  const n = Number(amountYuan);
  if (!Number.isFinite(n)) return 2;
  return Math.min(5, Math.max(1, Math.round(n) || 1));
}

/** 搭子局守约金免费额度门：本周已免次数达到上限后，发布须交 ¥1 防刷诚意金。 */
export function buddyDepositRequired(opts: {
  usedThisWeek: number;
  quota: number;
  hasPaidDeposit: boolean;
}): boolean {
  return opts.usedThisWeek >= opts.quota && !opts.hasPaidDeposit;
}

const AD_PROMO_PATTERNS: Array<{ re: RegExp; label: string }> = [
  { re: /公众号|订阅号|服务号/i, label: "公众号引流" },
  { re: /楼盘|房产中介|看房|样板间|认筹/i, label: "房产推广" },
  { re: /加微信|加我\s*v信|私信我领|扫码进群|进群领取|拉群|裂变/i, label: "私域引流" },
  { re: /代理加盟|招商加盟|加盟我|包赚|日入过千|刷单返佣|兼职刷/i, label: "招商刷单" },
  { re: /限时优惠|全场\s*\d+\s*折|点击链接|https?:\/\/\S*\.(?:com|cn|xyz)\//i, label: "促销外链" },
];

/** 搭子局广告拦截（纯函数）：命中商业推广/引流词条即拒（软硬由调用方映射 400）。 */
export function detectBuddyPromo(text: string): { hit: boolean; labels: string[] } {
  const labels: string[] = [];
  for (const p of AD_PROMO_PATTERNS) {
    if (p.re.test(text) && !labels.includes(p.label)) labels.push(p.label);
  }
  return { hit: labels.length > 0, labels };
}

/** 免费搭子额度：普通 2 次/周、会员 8 次/周（绝不无限免费）。 */
export const BUDDY_FREE_WEEKLY_NORMAL = 2;
export const BUDDY_FREE_WEEKLY_MEMBER = 8;

export function buddyFreeQuota(isMember: boolean): number {
  return isMember ? BUDDY_FREE_WEEKLY_MEMBER : BUDDY_FREE_WEEKLY_NORMAL;
}

/** 发布周窗口键（ISO 周起始日 UTC 口径）。 */
export function weekWindowStartIso(nowMs: number = Date.now()): string {
  const d = new Date(nowMs);
  const day = (d.getUTCDay() + 6) % 7; // 周一起始
  const monday = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day));
  return monday.toISOString();
}
