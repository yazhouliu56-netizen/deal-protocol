/**
 * 模块10 大厅语音/文本复杂意图确定性解析（纯函数）：
 * "找附近 5 公里内的维修单 200 元以上""纯线上单" → 类目 + 价格区间 +
 * 距离半径 + 纯线上 + 距离排序的组合筛选；解析不出结构化部分时剩余文本
 * 回落为纯关键词（调用方保留原行为）。无外部依赖，可单测。
 */

export interface HallVoiceIntent {
  /** 剩余关键词（已剔除已解析片段；全部解析完可为空串）。 */
  query: string;
  category?: string;
  minPrice?: number;
  maxPrice?: number;
  distanceKm?: number;
  onlineOnly?: boolean;
  sortByDistance?: boolean;
}

export function parseHallVoiceIntent(text: string, categories: string[]): HallVoiceIntent {
  let rest = String(text ?? "").trim();
  const out: HallVoiceIntent = { query: "" };
  if (!rest) return out;
  let consumed = false;

  // 类目：场景名互含或任一双字片段命中（如"维修"命中"家电维修"），取最长命中类目
  const cat = categories
    .filter((c) => {
      if (!c) return false;
      if (rest.includes(c) || (c.length >= 2 && rest.length >= 2 && c.includes(rest))) return true;
      for (let i = 0; i + 2 <= c.length; i++) {
        if (rest.includes(c.slice(i, i + 2))) return true;
      }
      return false;
    })
    .sort((a, b) => b.length - a.length)[0];
  if (cat) {
    out.category = cat;
    rest = rest.split(cat).join(" ");
    consumed = true;
  }

  // 纯线上
  if (/纯线上|线上单|远程交付|不用上门|线上办理/.test(rest)) {
    out.onlineOnly = true;
    rest = rest.replace(/纯线上|线上单|远程交付|不用上门|线上办理/g, " ");
    consumed = true;
  }

  // 距离半径：数字+公里/km；裸"附近/最近/离我"只排序不卡半径
  const kmMatch = rest.match(/(\d+(?:\.\d+)?)\s*(?:公里|km|千米)/i);
  if (kmMatch) {
    const km = Number(kmMatch[1]);
    if (Number.isFinite(km) && km > 0) {
      out.distanceKm = km;
      out.sortByDistance = true;
      rest = rest.replace(kmMatch[0], " ");
      consumed = true;
    }
  } else if (/附近|最近|离我最近|离我|身边/.test(rest)) {
    out.sortByDistance = true;
    rest = rest.replace(/附近|最近|离我最近|离我|身边/g, " ");
    consumed = true;
  }

  // 价格：X 元以上/大于/至少 → 下限；X 元以下/以内/封顶 → 上限（无元字但带比较语亦认）
  const minM = rest.match(/(\d{2,}(?:\.\d+)?)\s*元?\s*(?:以上|大于|超过|至少|起步)/);
  if (minM) {
    out.minPrice = Number(minM[1]);
    rest = rest.replace(minM[0], " ");
    consumed = true;
  }
  const maxM = rest.match(/(\d{2,}(?:\.\d+)?)\s*元?\s*(?:以下|以内|封顶|不超过)/);
  if (maxM) {
    out.maxPrice = Number(maxM[1]);
    rest = rest.replace(maxM[0], " ");
    consumed = true;
  }

  // 残余关键词：去填充词后回落纯文本匹配
  const cleaned = rest
    .replace(/找|想找|我要|给我|来|的|单|需求|任务|活/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  out.query = consumed ? cleaned : rest.trim();
  return out;
}
