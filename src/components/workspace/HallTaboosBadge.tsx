"use client";

/**
 * 第2A刀：大厅卡家庭共享禁忌脱敏徽标（独立小组件，守 ProviderView 棘轮行数）。
 * 仅渲染服务端下发的脱敏 householdTaboos；空数组零渲染，最多展两段 + 余量计数。
 */
export default function HallTaboosBadge({
  taboos,
  demandId,
}: {
  taboos?: string[];
  demandId?: string;
}) {
  const tabs = (taboos ?? []).filter((t) => typeof t === "string" && t.trim());
  if (tabs.length === 0) return null;
  const shown = tabs.slice(0, 2).join("；");
  return (
    <span
      className="mt-1 inline-flex max-w-full items-center rounded-full bg-[var(--color-duo-blue-mist)] px-2.5 py-0.5 text-[11px] font-bold text-[var(--color-duo-blue-ink)]"
      title={`家庭禁忌：${tabs.join("；")}`}
      data-testid={demandId ? `hall-household-taboos-${demandId}` : "hall-household-taboos"}
    >
      家庭禁忌：{shown}{tabs.length > 2 ? ` 等${tabs.length}项` : ""}
    </span>
  );
}
