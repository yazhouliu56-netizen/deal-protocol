/**
 * 批17A 公开服务目录数据层（服务端专用，浏览器不得直引）：
 * - 只读已启用 ammo_templates（official/trial），价格一律取模板 pricing_config 派生区间，
 *   首页胶囊起价锚与 /services 攻略页同源（宪法 #4：先配表后写码，禁前端写死价）；
 * - 城市页护栏：仅「种子开放城市」或「库内有真实需求信号」生成有效页，其余 notFound 防空壳 SEO；
 * - 近90天成交数按 contracts 终局行 terms 类目归集（无信号不展示，不编造）。
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { getServiceClient } from "../supabase-client";
import {
  pricingConfigToBase,
  type AmmoPricingConfig,
  type AmmoValueType,
  type TemplateBaseRange,
} from "../ammo/template-config";
import { withTimeout } from "../with-timeout";

type Svc = SupabaseClient;

export interface CityRef {
  slug: string;
  name: string;
  seedOpen: boolean;
}

export interface ServiceGuideQuestion {
  question: string;
  required: boolean;
}

export interface ServiceEntry {
  ammoId: string;
  category: string;
  valueType: AmmoValueType;
  base: TemplateBaseRange;
  guideQuestions: ServiceGuideQuestion[];
  settled90d: number;
}

/** 本地默认开放种子城市（17A 护栏口径：种子城市 ∩ 模板启用即可生成攻略页）。 */
export const CITY_DIRECTORY: CityRef[] = [
  { slug: "beijing", name: "北京", seedOpen: true },
  { slug: "shanghai", name: "上海", seedOpen: true },
  { slug: "guangzhou", name: "广州", seedOpen: true },
  { slug: "shenzhen", name: "深圳", seedOpen: true },
  { slug: "chengdu", name: "成都", seedOpen: true },
  { slug: "hangzhou", name: "杭州", seedOpen: true },
  { slug: "wuhan", name: "武汉", seedOpen: true },
  { slug: "nanjing", name: "南京", seedOpen: true },
  { slug: "tianjin", name: "天津", seedOpen: true },
  { slug: "suzhou", name: "苏州", seedOpen: true },
  { slug: "xian", name: "西安", seedOpen: true },
  { slug: "changsha", name: "长沙", seedOpen: true },
  { slug: "zhengzhou", name: "郑州", seedOpen: true },
  { slug: "chongqing", name: "重庆", seedOpen: true },
  { slug: "qingdao", name: "青岛", seedOpen: true },
  { slug: "xiamen", name: "厦门", seedOpen: true },
];

export function findDirectoryCity(slug: string): CityRef | null {
  const s = String(slug ?? "").trim().toLowerCase();
  if (!s) return null;
  return CITY_DIRECTORY.find((c) => c.slug === s) ?? null;
}

/** 起价锚 = 模板参考区间下限（整数元）。 */
export function startPriceYuan(entry: Pick<ServiceEntry, "base">): number {
  return Math.round(entry.base.min);
}

function parseTermsCategory(terms: unknown): string {
  let obj: Record<string, unknown> | null = null;
  if (terms && typeof terms === "object") obj = terms as Record<string, unknown>;
  else if (typeof terms === "string" && terms) {
    try {
      obj = JSON.parse(terms) as Record<string, unknown>;
    } catch {
      obj = null;
    }
  }
  const cat = obj?.category;
  return typeof cat === "string" ? cat : "";
}

/** 近90天已结算合同按类目计数（terms.category 精确或别名互含归集；查询失败回空表不抛）。 */
export async function loadSettledCounts90d(svc: Svc): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  try {
    const since = new Date(Date.now() - 90 * 24 * 3600_000).toISOString();
    const { data, error } = await svc
      .from("contracts")
      .select("terms")
      .eq("fund_status", "SETTLED")
      .gte("settled_at", since)
      .limit(1000);
    if (error || !data) return counts;
    for (const row of data as Array<Record<string, unknown>>) {
      const cat = parseTermsCategory(row.terms);
      if (cat) counts.set(cat, (counts.get(cat) ?? 0) + 1);
    }
  } catch {
    /* 无库/无表：统计缺省，不阻断目录 */
  }
  return counts;
}

function categoryMatches(contractCategory: string, entryCategory: string, aliases: string[]): boolean {
  if (!contractCategory) return false;
  if (contractCategory === entryCategory) return true;
  if (aliases.includes(contractCategory)) return true;
  return aliases.some((a) => a && (contractCategory.includes(a) || a.includes(contractCategory)));
}

const ENTRY_COLS = "ammo_id, category, value_type, lifecycle_status, pricing_config, guide_questions, aliases, enabled";

/** 已启用且有合法价格区间的模板目录（official/trial；merged/disabled 与无价格者剔除）。 */
export async function loadServiceEntries(svc: Svc): Promise<ServiceEntry[]> {
  const { data, error } = await svc
    .from("ammo_templates")
    .select(ENTRY_COLS)
    .eq("enabled", true)
    .in("lifecycle_status", ["official", "trial"])
    .order("category", { ascending: true })
    .limit(200);
  if (error || !data) return [];
  const settled = await loadSettledCounts90d(svc);
  const settledEntries = [...settled.entries()];
  const out: ServiceEntry[] = [];
  for (const raw of data as Array<Record<string, unknown>>) {
    const category = String(raw.category ?? "").trim();
    const ammoId = String(raw.ammo_id ?? "").trim();
    if (!category || !ammoId) continue;
    const base = pricingConfigToBase((raw.pricing_config ?? null) as AmmoPricingConfig | null, category);
    if (!base) continue;
    const vt = raw.value_type === "experiential" || raw.value_type === "hybrid" ? raw.value_type : "functional";
    const guideQuestions: ServiceGuideQuestion[] = (Array.isArray(raw.guide_questions) ? raw.guide_questions : [])
      .map((q) => {
        const o = q as Record<string, unknown>;
        return { question: String(o.question ?? "").trim(), required: o.required === true };
      })
      .filter((q) => q.question.length > 0);
    const aliases = (Array.isArray(raw.aliases) ? raw.aliases : []).map(String);
    const settled90d = settledEntries
      .filter(([cat]) => categoryMatches(cat, category, aliases))
      .reduce((sum, [, n]) => sum + n, 0);
    out.push({
      ammoId,
      category,
      valueType: vt as AmmoValueType,
      base,
      guideQuestions,
      settled90d,
    });
  }
  return out;
}

/**
 * 城市解析护栏：目录种子城市直接放行；目录外城市名须库内有真实需求信号
 * （demands.location 模糊命中；列缺席/查询失败按无信号处理）才放行，否则 null → notFound。
 */
export async function resolveCity(svc: Svc, slugParam: string): Promise<CityRef | null> {
  const raw = String(slugParam ?? "").trim();
  if (!raw) return null;
  const dir = findDirectoryCity(raw);
  if (dir) return dir;
  let name = raw;
  try {
    name = decodeURIComponent(raw);
  } catch {
    name = raw;
  }
  if (!name || name.length > 20) return null;
  try {
    const { data, error } = await svc.from("demands").select("id").ilike("location", `%${name}%`).limit(1);
    if (!error && (data ?? []).length > 0) return { slug: raw, name, seedOpen: false };
  } catch {
    /* 无信号 */
  }
  return null;
}

/** 胶囊起价映射：类目名 + 全部别名 → 起价（供首页 EXAMPLES 胶囊按 preset.category 查价）。 */
export function capsuleStartPriceMap(entries: ServiceEntry[]): Record<string, number> {
  const map: Record<string, number> = {};
  for (const e of entries) {
    const price = startPriceYuan(e);
    map[e.category] = price;
  }
  return map;
}

export function capsulePriceMapFromEntries(entries: Array<{ category: string; aliases: string[]; base: TemplateBaseRange }>): Record<string, number> {
  const map: Record<string, number> = {};
  for (const e of entries) {
    const price = Math.round(e.base.min);
    if (!(e.category in map)) map[e.category] = price;
    for (const a of e.aliases) {
      if (a && !(a in map)) map[a] = price;
    }
  }
  return map;
}

/** 首页查价 DB 查询硬超时（毫秒）：超时即降级 {}（胶囊不显锚），首页渲染不被 DB 抖动拖死。 */
export const CAPSULE_QUERY_TIMEOUT_MS = 1200;

/**
 * 首页服务端注入专用：读目录并组装胶囊起价表；无库/无 env/查询超时时回 {}（胶囊不显锚，降级不阻断）。
 * 第6刀：查询加 1200ms 超时熔断——DB 不可达/慢查时首页 ≤1.2s 完成降级（价格须源自模板配置，禁静态写死价）。
 */
export async function loadCapsuleStartPrices(): Promise<Record<string, number>> {
  let rows: Array<Record<string, unknown>> | null;
  try {
    const svc = getServiceClient();
    const query = svc
      .from("ammo_templates")
      .select(ENTRY_COLS)
      .eq("enabled", true)
      .in("lifecycle_status", ["official", "trial"])
      .limit(200) as unknown as Promise<{ data: unknown }>;
    const res = await withTimeout(query, CAPSULE_QUERY_TIMEOUT_MS, "capsule-prices-timeout");
    rows = (res.data ?? null) as Array<Record<string, unknown>> | null;
  } catch (e) {
    console.warn("[catalog] loadCapsuleStartPrices degraded to {} (capsule anchors hidden)", {
      timeoutMs: CAPSULE_QUERY_TIMEOUT_MS,
      reason: e instanceof Error ? e.name : "unknown",
    });
    return {};
  }
  if (!rows) return {};
  try {
    const entries: Array<{ category: string; aliases: string[]; base: TemplateBaseRange }> = [];
    for (const raw of rows) {
      const category = String(raw.category ?? "").trim();
      if (!category) continue;
      const base = pricingConfigToBase((raw.pricing_config ?? null) as AmmoPricingConfig | null, category);
      if (!base) continue;
      entries.push({
        category,
        aliases: (Array.isArray(raw.aliases) ? raw.aliases : []).map(String),
        base,
      });
    }
    return capsulePriceMapFromEntries(entries);
  } catch {
    return {};
  }
}

/** 攻略页服务端专用：按 ammo_id 取单条目录项（无则 null → notFound）。 */
export async function loadServiceEntryByAmmoId(svc: Svc, ammoId: string): Promise<ServiceEntry | null> {
  const entries = await loadServiceEntries(svc);
  return entries.find((e) => e.ammoId === ammoId) ?? null;
}
