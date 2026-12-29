import { callLLM } from "@/lib/llm"
import { resolveDynamicAmmoByInput } from "@/ammo/registry"
import { resolveCanonicalCategory } from "@/base/order/canonical-categories"

export interface DemandInfo {
  title: string
  description: string
  category: string
  dbCategory: string
  budgetMin: number | null
  budgetMax: number | null
  urgency: "high" | "medium" | "low"
  address: string | null
}

/**
 * 开放式类目解析（3A Task3）：LLM 返回的自由类目先经动态模板/弹药池匹配，
 * 命中已知 DB 类目则归一；再以关键词落到四个平台标准类目；其余原样透传
 * （demands/protocols 的 category 为自由文本，新类目不再被强行塞进「家政」）。
 */
const STANDARD_DB_CATEGORIES = ["家政", "交友", "按摩", "医疗陪护"] as const;

const DB_CATEGORY_KEYWORD_RULES: Array<[RegExp, string]> = [
  [/陪护|医疗|医院|康复护理/, "医疗陪护"],
  [/按摩|推拿|理疗|足疗/, "按摩"],
  [/社交|交友|陪玩|游戏|饭局|组局|约会/, "交友"],
  [/维修|保洁|家政|打扫|安装|搬家|清洗|疏通|收纳/, "家政"],
];

export function resolveDbCategory(rawCategory: string): string {
  const raw = (rawCategory || "").trim().slice(0, 20);
  if (!raw) return "其他";
  if ((STANDARD_DB_CATEGORIES as readonly string[]).includes(raw)) return raw;
  // 动态模板池命中（AI 量产弹药 aliases/category）→ 用其标准类目名
  try {
    const dyn = resolveDynamicAmmoByInput(raw);
    if (dyn) {
      const dynCat = dyn.category?.trim();
      if (dynCat && (STANDARD_DB_CATEGORIES as readonly string[]).includes(dynCat)) return dynCat;
      if (dynCat) return dynCat.slice(0, 20);
    }
  } catch {
    /* 注册表不可用时走关键词规则 */
  }
  for (const [re, dbCat] of DB_CATEGORY_KEYWORD_RULES) {
    if (re.test(raw)) return dbCat;
  }
  return raw;
}

const SYSTEM_PROMPT = `你是一个服务需求分析专家。分析用户的描述，提取结构化信息。
category：用最贴切的中文短类目自由填写（10字内，如「家政保洁」「家电维修」「陪玩社交」「上门美甲」「搬家」），不限于固定枚举；确实无法判断时填「其他服务」。
紧急度：high（今天就要）、medium（这周内）、low（不着急）
如果用户没有提到预算，返回 null
如果用户没有提到地址，返回 null

示例：
用户说："空调不制冷了，需要加氟，在三里屯SOHO，今天下午能来吗？"
→ {"title":"空调加氟","category":"家电维修","description":"空调不制冷了，需要加氟，在三里屯SOHO","budgetMin":null,"budgetMax":null,"urgency":"high","address":"三里屯SOHO"}

用户说："周末想找个女生一起吃饭看电影，我在朝阳区"
→ {"title":"约饭看电影","category":"陪玩社交","description":"周末想找个女生一起吃饭看电影","budgetMin":null,"budgetMax":null,"urgency":"medium","address":"朝阳区"}

用户说："厨房深度保洁，大概200-300块，越快越好"
→ {"title":"厨房深度保洁","category":"家政保洁","description":"厨房深度保洁","budgetMin":200,"budgetMax":300,"urgency":"high","address":null}`

export async function classifyDemand(input: string): Promise<DemandInfo> {
  const raw = await callLLM(SYSTEM_PROMPT, `分析以下服务需求：\n${input}\n\n请按JSON格式返回：
{
  "title": "简短标题（10字以内）",
  "category": "自由短类目（10字内）",
  "description": "完整描述",
  "budgetMin": 最低预算或null,
  "budgetMax": 最高预算或null,
  "urgency": "high|medium|low",
  "address": "地址或null"
}`, { temperature: 0.1, task: "classify" })

  try {
    const result = JSON.parse(raw)
    const rawCategory =
      typeof result.category === "string" && result.category.trim()
        ? result.category.trim().slice(0, 20)
        : "其他服务"
    return {
      title: result.title ?? "服务需求",
      description: result.description ?? input,
      // Canonical 真源对齐：历史别名/自由短类目命中标准类目则用标准名，未命中原样透传；dbCategory 仍走 L1 库口径不变
      category: resolveCanonicalCategory(rawCategory)?.name ?? rawCategory,
      dbCategory: resolveDbCategory(rawCategory),
      budgetMin: typeof result.budgetMin === "number" ? result.budgetMin : null,
      budgetMax: typeof result.budgetMax === "number" ? result.budgetMax : null,
      urgency: ["high", "medium", "low"].includes(result.urgency) ? result.urgency : "medium",
      address: result.address ?? null,
    }
  } catch {
    return {
      title: input.length > 20 ? input.slice(0, 20) + "..." : input,
      description: input,
      category: "其他",
      dbCategory: "其他",
      budgetMin: null,
      budgetMax: null,
      urgency: "medium",
      address: null,
    }
  }
}
