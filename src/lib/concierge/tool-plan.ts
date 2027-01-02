/**
 * 路由侧工具规划助手（第 5 切片）：快轨未命中且为查询类问句时，
 * 才用带 8s 超时预算的 completeText 做一次轻量规划；任何失败都回落空计划，绝不阻塞主回复。
 * 规划输出恒过 harness 白名单与游客隔离（parseToolPlanJson），规划器无权越界。
 */
import { completeText } from "@/adapters/ai/gateway/engine";
import {
  matchToolsFastTrack,
  parseToolPlanJson,
  shouldPlanTools,
  validateToolPlan,
  type ToolCall,
} from "@/base/concierge/harness";

const PLANNER_SYSTEM = [
  "你是工具规划器。只能从这 5 个只读工具中选（按需，最多 3 个）：",
  "lookup_active_orders 查本人活跃订单与待办；lookup_settled_history 查已结案与花销简报；",
  "check_fixed_providers_status 查家庭固定熟人在线与资质；estimate_category_market 查行情与附近供给；",
  "inspect_household_profile 查家庭档案、长期委托与记住的习惯。",
  "游客只能选 estimate_category_market。闲聊或普通发单需求选空数组。",
  '只输出 JSON：{"tools":[{"tool":"工具名"}]}，不要输出任何其他文字。',
].join("\n");

export async function planToolCalls(input: {
  message: string;
  isGuest: boolean;
  useLlm: boolean;
}): Promise<ToolCall[]> {
  const fast = validateToolPlan(matchToolsFastTrack(input.message), input.isGuest);
  if (fast.length) return fast;
  if (!input.useLlm || !shouldPlanTools(input.message)) return [];
  try {
    const outcome = await completeText({
      task: "classify",
      messages: [
        { role: "system", content: PLANNER_SYSTEM + (input.isGuest ? "\n当前是游客，只能选 estimate_category_market。" : "") },
        { role: "user", content: input.message.slice(0, 400) },
      ],
      temperature: 0,
      maxTokens: 160,
      timeoutMs: 8000,
      jsonMode: true,
    }).catch(() => null);
    if (!outcome?.ok || !outcome.content) return [];
    return parseToolPlanJson(outcome.content, input.isGuest);
  } catch {
    return [];
  }
}
