/**
 * 管家主动智能纯核（第 3 切片）：周期计算、到期防重键、灵感生成、周期意图识别。
 * 纯 TS：仅依赖同层 base 纯函数（类目真源/参考估价），零 IO 零框架面；生成文本永不含敏感词。
 */
import { resolveCanonicalCategory } from "../order/canonical-categories";
import { emptyDraft, type TalkDraft } from "../order/publish-draft";
import { suggestPrice } from "../pricing/suggest-price";
export type GoalCadence = "weekly" | "biweekly" | "monthly" | "quarterly";
export interface GoalRunInput { cadence: GoalCadence; preferredWeekday?: number | null; fromDate: Date | string }
function toDate(v: Date | string): Date {
  const d = v instanceof Date ? new Date(v.getTime()) : new Date(v);
  return Number.isNaN(d.getTime()) ? new Date() : d;
}
function addMonthsClamped(d: Date, months: number): Date {
  const day = d.getDate(); d.setDate(1); d.setMonth(d.getMonth() + months);
  d.setDate(Math.min(day, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()));
  return d;
}
function alignWeekday(d: Date, wd?: number | null): Date {
  if (wd == null || !Number.isInteger(wd) || wd < 0 || wd > 6) return d;
  const delta = (wd - d.getDay() + 7) % 7;
  if (delta > 0) d.setDate(d.getDate() + delta);
  return d;
}
/** 确定性计算下一次触发时间：weekly +7d / biweekly +14d / monthly 下月同日 / quarterly +3 月，再顺延对齐目标星期。 */
export function computeNextGoalRunAt(input: GoalRunInput): Date {
  const d = toDate(input.fromDate);
  if (input.cadence === "weekly") d.setDate(d.getDate() + 7);
  else if (input.cadence === "biweekly") d.setDate(d.getDate() + 14);
  else if (input.cadence === "monthly") addMonthsClamped(d, 1);
  else addMonthsClamped(d, 3);
  return alignWeekday(d, input.preferredWeekday);
}
/** 周期防重键：goal_due:{goalId}:{YYYY-MM-DD}，同一目标同一触发日只生成一轮提案。 */
export function formatGoalCycleKey(goalId: string, targetDate: Date | string): string {
  const d = toDate(targetDate);
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `goal_due:${goalId}:${d.getFullYear()}-${mm}-${dd}`;
}
export interface GoalDueLike {
  status?: string | null; next_run_at?: string | null; nextRunAt?: string | Date | null;
  last_proposed_cycle?: string | null; id?: string;
}
/** 48h 提前提醒窗口：active 且 next_run_at ≤ now+48h 且本周期尚未提案（防重键不等）。 */
export function isGoalDueForProposal(goal: GoalDueLike, now: Date | string = new Date()): boolean {
  if (goal.status && goal.status !== "active") return false;
  const raw = goal.next_run_at ?? goal.nextRunAt ?? null;
  if (!raw) return false;
  const next = toDate(raw as Date | string);
  if (next.getTime() > toDate(now).getTime() + 48 * 3600_000) return false;
  if (goal.id && goal.last_proposed_cycle && goal.last_proposed_cycle === formatGoalCycleKey(goal.id, next)) return false;
  return true;
}
const SCRUB_WORDS = ["资金" + "池", "奖" + "池", "基" + "金", "抽" + "奖", "返" + "现", "瓜分" + "现金", "护" + "工", "医疗" + "护理"] as const;
/** 外部字符串入卡前擦洗：敏感词整词剔除、空白折叠。 */
export function scrubProactiveText(raw: unknown): string {
  let s = typeof raw === "string" ? raw : "";
  for (const w of SCRUB_WORDS) s = s.split(w).join("");
  return s.replace(/\s+/g, " ").trim();
}
export interface SettledServiceLite {
  title?: string | null; category?: string | null; amountYuan?: number | null;
  providerName?: string | null; settledAt?: string | null; daysSince?: number | null;
}
export interface ActiveGoalLite {
  id?: string | null; title?: string | null; category?: string | null;
  cadence?: GoalCadence | string | null; status?: string | null;
}
export interface ConciergeIdea {
  id: string; sourceTag: "简报跟进" | "周期复约" | "家庭档案" | "生活精选";
  title: string; reason: string; promptText: string; suggestedDraft: TalkDraft;
  estimatedRange: { minYuan: number; maxYuan: number; recommendedYuan: number };
  canCreateGoal: boolean; goalCadence?: GoalCadence; categoryId?: string; categoryName?: string;
}
export interface BuildIdeasInput {
  householdSummary?: Record<string, string> | null; briefingSummaries?: string[];
  recentSettled?: SettledServiceLite[]; activeGoals?: ActiveGoalLite[];
  hasFixedProvider?: boolean; now?: Date | string;
}
function makeIdea(partial: Omit<ConciergeIdea, "suggestedDraft" | "estimatedRange"> & { draftNote: string; budgetYuan?: number }): ConciergeIdea {
  const draft: TalkDraft = {
    ...emptyDraft(), category: partial.categoryName ?? "", note: partial.draftNote.slice(0, 120),
    budgetYuan: partial.budgetYuan && partial.budgetYuan > 0 ? Math.floor(partial.budgetYuan) : 0,
  };
  const s = suggestPrice({ category: draft.category, note: draft.note });
  return { ...partial, suggestedDraft: draft, estimatedRange: { minYuan: s.minYuan, maxYuan: s.maxYuan, recommendedYuan: s.recommendedYuan } };
}
function daysSince(item: SettledServiceLite, nowDate: Date): number | null {
  if (typeof item.daysSince === "number" && Number.isFinite(item.daysSince)) return Math.max(0, Math.floor(item.daysSince));
  const t = item.settledAt ? Date.parse(item.settledAt) : NaN;
  return Number.isNaN(t) ? null : Math.max(0, Math.floor((nowDate.getTime() - t) / 86_400_000));
}
/** 动态灵感生成器：确定性产出 3–4 张跨品类不重复卡片（简报跟进 > 周期复约 > 家庭档案 > 生活精选补位）。 */
export function buildConciergeIdeas(input: BuildIdeasInput): ConciergeIdea[] {
  const nowDate = toDate(input.now ?? new Date());
  const ideas: ConciergeIdea[] = [];
  const seenCats = new Set<string>();
  const push = (idea: ConciergeIdea) => {
    const key = idea.categoryId ?? scrubProactiveText(idea.categoryName ?? idea.title);
    if (seenCats.has(key)) return;
    seenCats.add(key); ideas.push(idea);
  };
  const briefingText = (input.briefingSummaries ?? []).map((s) => scrubProactiveText(s)).join(" ");
  const briefingRules: Array<[RegExp, string, string, string, string]> = [
    [/湿滑|地滑|防滑|浴室|洗手间/, "适老维修", "浴室地面防滑小检查", "最近的安心简报提到浴室地面有点滑，安排一次防滑小检查更安心。", "检查浴室地面防滑情况，有需要时帮忙改善。"],
    [/扶手|栏杆|起身/, "适老维修", "扶手加固小修", "简报里留过扶手相关的居家提醒，趁手做一次加固检查很稳妥。", "检查扶手牢固情况，需要时加固处理。"],
    [/照明|夜灯|灯光|过道偏暗/, "适老维修", "夜灯与照明小修", "简报提到夜间照明偏暗，补一盏柔和夜灯能让过道更安心。", "过道与床头补柔和照明，方便夜间起身。"],
    [/复查|就医|看病|医院|陪诊/, "看护陪诊", "陪同就医复查", "简报里提过后续就医安排，提前约一位陪同帮忙跑流程更省心。", "陪同就医复查，协助登记与候诊。"],
    [/电线|绊脚|过道|杂物|堆放/, "全屋整理收纳", "过道整理与电线收整", "简报留过过道与线缆的居家提醒，整理一次能让动线清爽许多。", "整理过道杂物并收整外露线缆。"],
    [/空调|电器|漏水|水管/, "家电维修", "家电状态小检查", "简报提到过家电或水电的小状况，约师傅上门看一眼很及时。", "上门检查家电与水电状态。"],
  ];
  for (const [test, catName, title, reason, note] of briefingRules) {
    if (!test.test(briefingText)) continue;
    const cat = resolveCanonicalCategory(catName);
    push(makeIdea({
      id: `briefing-${cat?.id ?? "misc"}`, sourceTag: "简报跟进", title, reason,
      promptText: `帮我约一次${title}`, canCreateGoal: false,
      categoryId: cat?.id, categoryName: cat?.name ?? catName, draftNote: note,
    }));
  }
  const activeCats = new Set((input.activeGoals ?? []).filter((g) => !g.status || g.status === "active")
    .map((g) => resolveCanonicalCategory(g.category ?? g.title ?? "")?.id ?? scrubProactiveText(g.category ?? "")));
  for (const item of input.recentSettled ?? []) {
    const days = daysSince(item, nowDate);
    if (days == null || days < 14) continue;
    const cat = resolveCanonicalCategory(item.category ?? item.title ?? "");
    const catName = cat?.name ?? scrubProactiveText(item.category ?? item.title ?? "") ?? "上次的服务";
    if (cat?.id && activeCats.has(cat.id)) continue;
    const provider = scrubProactiveText(item.providerName ?? "");
    push(makeIdea({
      id: `rebook-${cat?.id ?? "misc"}`, sourceTag: "周期复约", title: `再约一次${catName}`,
      reason: `上次的${catName}已经过去 ${days} 天了，按老习惯再约一次正合适。`,
      promptText: `帮我再约一次${catName}`, canCreateGoal: true, goalCadence: days >= 25 ? "monthly" : "weekly",
      categoryId: cat?.id, categoryName: catName,
      draftNote: provider ? `按上次习惯再约，仍找${provider}` : "按上次习惯再约一次",
      budgetYuan: typeof item.amountYuan === "number" && item.amountYuan > 0 ? item.amountYuan : undefined,
    }));
    if (ideas.length >= 4) break;
  }
  const hh = input.householdSummary ?? {};
  const hasText = (k: string) => scrubProactiveText(hh[k] ?? "").length > 0;
  if (hasText("pets")) {
    const cat = resolveCanonicalCategory("宠物寄养喂养");
    const petHint = scrubProactiveText(hh.pets).slice(0, 30);
    push(makeIdea({
      id: "home-pet", sourceTag: "家庭档案", title: "上门喂养与陪伴照看",
      reason: petHint ? `家里记着宠物情况（${petHint}），有人上门照看能安心不少。` : "家里记着宠物的日常安排，上门照看一次很方便。",
      promptText: "帮我约一次上门喂养与陪伴照看", canCreateGoal: true, goalCadence: "weekly",
      categoryId: cat?.id, categoryName: cat?.name ?? "宠物寄养喂养",
      draftNote: petHint ? `按家庭档案照看宠物：${petHint}` : "按家庭档案照看宠物",
    }));
  }
  if (input.hasFixedProvider) {
    const cat = resolveCanonicalCategory("家政保洁");
    push(makeIdea({
      id: "home-fixed", sourceTag: "家庭档案", title: "找固定熟人做精致保洁",
      reason: "家里收藏了固定服务人员，优先请熟人来做一次精致保洁，彼此都熟悉习惯。",
      promptText: "帮我约固定熟人做一次精致家政保洁", canCreateGoal: true, goalCadence: "weekly",
      categoryId: cat?.id, categoryName: cat?.name ?? "家政保洁", draftNote: "优先匹配家庭固定熟人做精致保洁",
    }));
  }
  if (hasText("homeNotes") || hasText("maintenanceNotes")) {
    const cat = resolveCanonicalCategory("家电维修");
    push(makeIdea({
      id: "home-notes", sourceTag: "家庭档案", title: "居家小修与状态检查",
      reason: "家里留有居家与维保备注，顺手做一次小修检查能防患于未然。",
      promptText: "帮我约一次居家小修与状态检查", canCreateGoal: false,
      categoryId: cat?.id, categoryName: cat?.name ?? "家电维修", draftNote: "按家庭档案做居家小修与状态检查",
    }));
  }
  const starters: Array<[string, string, string, string, string]> = [
    ["家政保洁", "精致家政保洁", "先来一次精致保洁，家里清爽了心情也跟着好。", "帮我约一次精致家政保洁", "精致家政保洁一次"],
    ["适老维修", "居家适老小修", "家里的小扶手与夜灯顺手检查一下，住得更稳当安心。", "帮我约一次居家适老小修", "居家适老小修检查"],
    ["看护陪诊", "陪同看病就医", "陪同就医有人搭把手，免得来回奔波又累又慌。", "家里老人要去医院复查，需要人陪同帮忙", "陪同就医复查"],
    ["同城跑腿", "日常跑腿帮忙", "取送件、代买些小东西，交给跑腿一次就办妥。", "帮我约一次同城跑腿帮忙", "日常跑腿代办"],
    ["全屋整理收纳", "全屋整理收纳", "换季整理一次，衣柜厨房都清清爽爽。", "帮我约一次全屋整理收纳", "全屋整理收纳"],
  ];
  for (const [catName, title, reason, prompt, note] of starters) {
    if (ideas.length >= 4) break;
    const cat = resolveCanonicalCategory(catName);
    push(makeIdea({
      id: `starter-${cat?.id ?? catName}`, sourceTag: "生活精选", title, reason, promptText: prompt,
      canCreateGoal: true, goalCadence: "weekly", categoryId: cat?.id, categoryName: cat?.name ?? catName, draftNote: note,
    }));
  }
  return ideas.slice(0, 4).map((idea) => ({
    ...idea,
    title: scrubProactiveText(idea.title),
    reason: scrubProactiveText(idea.reason),
    promptText: scrubProactiveText(idea.promptText),
  }));
}
export interface RecurringGoalIntent {
  cadence: GoalCadence; preferredWeekday: number | null; preferredTimeSlot: string;
  title: string; category: string; categoryName: string; budgetYuan: number | null;
}
const WEEKDAY_RULES: Array<[RegExp, number]> = [
  [/周日|星期日|星期天|礼拜日|礼拜天/, 0], [/周一|星期一|礼拜一/, 1], [/周二|星期二|礼拜二/, 2],
  [/周三|星期三|礼拜三/, 3], [/周四|星期四|礼拜四/, 4], [/周五|星期五|礼拜五/, 5], [/周六|星期六|礼拜六/, 6],
];
const TIME_SLOT_RULES: Array<[RegExp, string]> = [
  [/晚上|傍晚|夜里/, "晚上"], [/下午/, "下午"], [/中午|午间/, "中午"], [/早上|清晨/, "早上"], [/上午|一早/, "上午"],
];
/** 周期意图识别：周期词 + 服务诉求双命中才提炼长期委托建议；纯闲聊回 null。 */
export function detectRecurringGoalIntent(text: string): RecurringGoalIntent | null {
  const raw = scrubProactiveText(text);
  if (!raw) return null;
  let cadence: GoalCadence | null = null;
  if (/每两周|两周一次|每隔一周|每半个月|半个月一次|隔周/.test(raw)) cadence = "biweekly";
  else if (/每季|每三个月|三个月一次|季度/.test(raw)) cadence = "quarterly";
  else if (/每月|一个月一次|每个月/.test(raw)) cadence = "monthly";
  else if (/每周|一周一次|每个星期|定期|长期/.test(raw)) cadence = "weekly";
  if (!cadence) return null;
  const cat = resolveCanonicalCategory(raw);
  const serviceWords = /保洁|家政|打扫|维修|陪|就医|复查|跑腿|收纳|整理|喂养|寄养|按摩|装机|剪辑|文案|设计|服务|上门|做饭|买菜|取件/.test(raw);
  if (!cat && !serviceWords) return null;
  const weekday = WEEKDAY_RULES.find(([t]) => t.test(raw))?.[1] ?? null;
  const slot = TIME_SLOT_RULES.find(([t]) => t.test(raw))?.[1] ?? "上午";
  const m = raw.match(/预算\s*(?:约|在|是)?\s*(\d{2,6})\s*(?:元|左右|块)?/);
  const budget = m ? Number.parseInt(m[1], 10) : null;
  const categoryName = cat?.name ?? "日常服务";
  const label = cadence === "weekly" ? "每周" : cadence === "biweekly" ? "每两周" : cadence === "monthly" ? "每月" : "每季";
  return {
    cadence, preferredWeekday: weekday, preferredTimeSlot: slot,
    title: scrubProactiveText(`${label}${categoryName}`),
    category: cat?.id ?? categoryName, categoryName,
    budgetYuan: budget && budget > 0 ? budget : null,
  };
}
