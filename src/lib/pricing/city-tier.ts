/**
 * 模块10 城市能级反查（纯函数）：从地址/商圈文本识别城市并映射消费系数档。
 * 无外部地理服务依赖；未识别城市回 undefined（估价按基准系数 1.0，不臆测）。
 */
const TIER1_CITIES = ["北京", "上海", "深圳", "广州"];
const TIER2_CITIES = [
  "成都", "杭州", "武汉", "西安", "南京", "天津", "苏州", "长沙", "郑州", "东莞",
  "青岛", "沈阳", "宁波", "昆明", "大连", "厦门", "福州", "无锡", "合肥", "重庆",
  "佛山", "哈尔滨", "济南", "温州", "石家庄", "长春", "太原", "南昌", "南宁", "呼和浩特",
];

export type CityTier = "tier1" | "tier2" | "tier3";

export function cityTierFromText(text: string | null | undefined): CityTier | undefined {
  const t = String(text ?? "");
  if (!t) return undefined;
  if (TIER1_CITIES.some((c) => t.includes(c))) return "tier1";
  if (TIER2_CITIES.some((c) => t.includes(c))) return "tier2";
  // 出现明确城市语境但不在一二线名录 → 三四线（避免对纯小区名误判：需带"市/区/县"或已知尾缀）
  if (/(市|区|县|新区)$/m.test(t) || /(市|区|县)/.test(t)) return "tier3";
  return undefined;
}
