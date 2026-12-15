/**
 * 批14 服务方 7 天档期纯聚合：把合同约定时间块与周期下期时间按本地自然日分桶。
 * 导出供 ScheduleWeek 组件与单测共用（无 DOM/网络依赖）。
 */
export interface ScheduleBlock {
  id: string;
  title: string;
  startsAt: string;
  kind: "contract" | "recurring";
  amountYuan?: number | null;
}

export interface ScheduleDay {
  dateKey: string;
  label: string;
  blocks: ScheduleBlock[];
}

const WEEK_LABELS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

export function dayKeyOf(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function dayLabelOf(d: Date): string {
  return `${WEEK_LABELS[d.getDay()]} ${d.getMonth() + 1}月${d.getDate()}日`;
}

function timeLabelOf(d: Date): string {
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** 未来 7 天（含今天）分桶：窗口外/时间非法块丢弃；桶内按时刻升序。 */
export function buildWeekSchedule(blocks: ScheduleBlock[], now: Date): ScheduleDay[] {
  const days: ScheduleDay[] = [];
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  for (let i = 0; i < 7; i++) {
    const d = new Date(startOfToday.getTime() + i * 86_400_000);
    days.push({ dateKey: dayKeyOf(d), label: dayLabelOf(d), blocks: [] });
  }
  const byKey = new Map(days.map((d) => [d.dateKey, d]));
  for (const b of blocks) {
    const t = Date.parse(b.startsAt);
    if (!Number.isFinite(t)) continue;
    const bucket = byKey.get(dayKeyOf(new Date(t)));
    if (bucket) bucket.blocks.push(b);
  }
  for (const d of days) {
    d.blocks.sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
  }
  return days;
}

export { timeLabelOf };
