/**
 * 服务方读单要点文本（6 批）：基于卡片既有行业侧重点/时间/预算/动态关注点生成的精炼人话摘要。
 * 纯函数：同一输入恒定输出，可直接上屏展开，也可交给 speak() 朗读。
 */
import type { DomainFocusSummary } from "./domain-focus";

export interface DemandReadingLike {
  title: string;
  description?: string | null;
  price?: number | null;
  budget?: number | null;
  timeslot_start?: string | null;
}

const HIGH_RISK_HINT_WORDS = ["高压", "高空", "电工", "看护", "陪诊", "医疗", "护工"];

export function buildDemandReadingText(d: DemandReadingLike, focus: DomainFocusSummary | null): string {
  const parts: string[] = [`这单是${d.title.trim() || "本地服务"}。`];
  if (focus?.scene) parts.push(`类型是${focus.scene}。`);
  if (focus && focus.tags.length > 0) {
    parts.push(`重点看：${focus.tags.join("、")}。`);
  }
  if (focus && focus.values.length > 0) {
    parts.push(`买家已确认的关注点：${focus.values.join("，")}。`);
  }
  if (focus && focus.photoFacts.length > 0) {
    parts.push(`现场照片识图结论：${focus.photoFacts.join("；")}。`);
  }
  if (d.price != null) parts.push(`预算约 ${d.price} 元。`);
  else if (d.budget != null) parts.push(`参考报价约 ${d.budget} 元。`);
  if (d.timeslot_start) {
    const t = new Date(d.timeslot_start);
    if (!Number.isNaN(t.getTime())) parts.push(`约定开始时间是${t.toLocaleString("zh-CN")}。`);
  }
  const desc = (d.description ?? "").trim().slice(0, 80);
  if (desc) parts.push(`需求说明：${desc}`);
  const hay = `${d.title} ${desc} ${focus?.scene ?? ""} ${(focus?.tags ?? []).join(" ")}`;
  if (HIGH_RISK_HINT_WORDS.some((w) => hay.includes(w))) {
    parts.push("提醒：这单可能涉及高风险资质，请确认自己证件齐全再接单。");
  }
  return parts.join("").slice(0, 400);
}
