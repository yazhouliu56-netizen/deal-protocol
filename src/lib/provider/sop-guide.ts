import type { SupabaseClient } from "@supabase/supabase-js";

type Svc = SupabaseClient;

/**
 * 批19B AI 行前工具清单与防背锅 SOP（缓存于 contracts.terms.providerSopGuide）：
 * - 优先统一网关轻量生成（JSON 三段式，短超时）；失败/不可用回落模板规则（按类目关键词）；
 * - 命中缓存直接返回，绝不重复调模型（建约后生成一次、终身复用本单）。
 */
export interface ProviderSopGuide {
  tools: string[];
  steps: string[];
  tips: string[];
  source: "ai" | "template";
}

const MAX_ITEM_CHARS = 60;

function cleanList(v: unknown, maxItems: number): string[] {
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  for (const x of v) {
    if (typeof x !== "string") continue;
    const s = x.trim().replace(/\s+/g, " ").slice(0, MAX_ITEM_CHARS);
    if (s && !out.includes(s)) out.push(s);
    if (out.length >= maxItems) break;
  }
  return out;
}

export function sanitizeSopGuide(raw: unknown, source: "ai" | "template" = "ai"): ProviderSopGuide | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const tools = cleanList(o.tools, 10);
  const steps = cleanList(o.steps, 5);
  const tips = cleanList(o.tips, 5);
  if (tools.length === 0 && steps.length === 0 && tips.length === 0) return null;
  return { tools, steps, tips, source };
}

/** 模板规则兜底（类目关键词 → 现场实操清单；AI 不可用时恒定可用）。 */
export function templateSopForCategory(categoryText: string): ProviderSopGuide {
  const t = String(categoryText ?? "");
  if (/家电|空调|冰箱|洗衣机|热水器|维修/.test(t)) {
    return {
      tools: ["万用表", "螺丝刀套装", "活动扳手", "绝缘手套", "检电笔", "扎带与绝缘胶布", "常用配件包（密封圈/滤芯/保险丝）"],
      steps: ["先拍故障现状与铭牌留底，再断电检测", "检测定损后与买家对齐工时与材料价再动手", "完工通电试运行 10 分钟并测压/测温复核", "清理现场并拍摄完工对比照"],
      tips: ["老旧角阀/水管易断：动手前先告知买家风险并拍照留底", "涉及材料采购先小票留证、金额与买家确认后再买", "高空/带电作业先断电挂牌，宁慢勿险"],
      source: "template",
    };
  }
  if (/装机|电脑/.test(t)) {
    return {
      tools: ["螺丝刀套装", "防静电手环", "硅脂", "扎带", "清灰气吹", "U 盘启动盘"],
      steps: ["先拍主机现状与接口位置留底", "装机后开机点亮并跑分/烤机 10 分钟", "线缆整理并拍摄完工照"],
      tips: ["拆机前提醒买家备份数据，丢失不担责须先对齐", "贵重配件（显卡/内存）当面拆封核验"],
      source: "template",
    };
  }
  if (/保洁|家政|清洁|收纳|整理/.test(t)) {
    return {
      tools: ["清洁剂套装", "抹布×3", "拖把", "玻璃刮", "手套", "垃圾袋"],
      steps: ["进门先拍现状（污渍/破损留底）", "由上到下、由里到外分区清洁", "完工后恢复原貌并拍收尾对比照"],
      tips: ["贵重/易碎物品先登记再动，破损第一时间拍照告知", "强腐蚀药剂先在角落试用防褪色"],
      source: "template",
    };
  }
  if (/宠物|寄养|遛狗/.test(t)) {
    return {
      tools: ["牵引绳", "拾便袋", "宠物粮（按买家清单）", "饮水碗", "消毒湿巾"],
      steps: ["接宠先拍状态与活动区域留底", "按清单喂食并记录进食/饮水", "每日回传照片与排泄情况"],
      tips: ["用药/忌口严格按买家清单，不擅自换粮", "离家前关窗锁门，钥匙不转交他人"],
      source: "template",
    };
  }
  return {
    tools: ["常用工具包", "记号笔与标签贴", "手套", "检测电笔"],
    steps: ["先拍现场现状留底", "关键工序完成后自检并拍照", "完工清理现场并拍摄对比照"],
    tips: ["存疑处先拍照告知买家再施工，避免口说无凭", "约定外增项先确认金额再动手"],
    source: "template",
  };
}

function parseTerms(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === "object") return raw as Record<string, unknown>;
  if (typeof raw === "string") {
    try {
      const v = JSON.parse(raw) as unknown;
      return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }
  return {};
}

/** AI 生成（网关优先）；任何失败回落模板规则（永不抛）。 */
export async function generateProviderSop(categoryText: string, titleText: string): Promise<ProviderSopGuide> {
  try {
    const { completeText } = await import("@/adapters/ai/gateway/engine");
    const raw = await completeText({
      task: "decompose",
      messages: [
        {
          role: "system",
          content:
            "你是上门服务老法师培训官。基于类目与标题给出极简可执行建议。只回 JSON：{\"tools\":[\"出发必带工具/耗材≤8项\"],\"steps\":[\"到场规范作业步骤3-5步\"],\"tips\":[\"防背锅避坑提示≤5条\"]}，每条一句话，不要解释过程。",
        },
        { role: "user", content: `类目：${categoryText || "通用服务"}\n标题：${titleText || ""}` },
      ],
      temperature: 0.3,
      maxTokens: 400,
      timeoutMs: 6000,
    });
    const text = typeof raw === "string" ? raw : ((raw as { content?: string } | null)?.content ?? "");
    const m = text.match(/\{[\s\S]*\}/);
    if (m) {
      const parsed = sanitizeSopGuide(JSON.parse(m[0]) as unknown, "ai");
      if (parsed && parsed.tools.length > 0 && parsed.steps.length > 0) return parsed;
    }
  } catch {
    /* AI 不可用回落模板（#10） */
  }
  return templateSopForCategory(`${categoryText} ${titleText}`);
}

/**
 * 读取或生成并缓存 SOP：terms.providerSopGuide 已存 → 直接返回（cached=true，不再调模型）；
 * 缺失 → 生成后回写 terms（JSON 字符串口径与建约一致）。
 */
export async function getOrCreateProviderSop(
  svc: Svc,
  contractId: string,
): Promise<{ guide: ProviderSopGuide; cached: boolean } | null> {
  const { data } = await svc.from("contracts").select("id, terms").eq("id", contractId).maybeSingle();
  const row = data as { id: string; terms?: unknown } | null;
  if (!row) return null;
  const terms = parseTerms(row.terms);
  const cached = sanitizeSopGuide(terms.providerSopGuide, (terms.providerSopGuide as { source?: unknown } | undefined)?.source === "template" ? "template" : "ai");
  if (cached) return { guide: cached, cached: true };
  const category = typeof terms.category === "string" ? terms.category : "";
  const title = typeof terms.title === "string" ? terms.title : "";
  const guide = await generateProviderSop(category, title);
  // 回写防覆盖：生成期间条款可能被并发更新（如改期同意刷新 terms.startsAt）；
  // 整行回写陈旧副本会抹掉新值。故重读最新 terms 后合并，并以原文做 CAS（terms 未变才落库），
  // 冲突重试 ≤3 次；仍冲突则放弃落库仅返回引导（下次加载重新生成/命中他人缓存）。
  for (let attempt = 0; attempt < 3; attempt++) {
    const { data: fresh } = await svc.from("contracts").select("terms").eq("id", contractId).maybeSingle();
    const freshRaw = (fresh as { terms?: unknown } | null)?.terms;
    const freshTerms = parseTerms(freshRaw);
    const freshCached = sanitizeSopGuide(
      freshTerms.providerSopGuide,
      (freshTerms.providerSopGuide as { source?: unknown } | undefined)?.source === "template" ? "template" : "ai",
    );
    if (freshCached) return { guide: freshCached, cached: true };
    const merged = {
      ...freshTerms,
      providerSopGuide: guide,
      providerSopGeneratedAt: new Date().toISOString(),
    };
    let query = svc.from("contracts").update({ terms: JSON.stringify(merged) }).eq("id", contractId);
    if (typeof freshRaw === "string") query = query.eq("terms", freshRaw);
    const { data: updated } = await query.select("id");
    if (updated && (updated as unknown[]).length > 0) return { guide, cached: false };
  }
  return { guide, cached: false };
}
