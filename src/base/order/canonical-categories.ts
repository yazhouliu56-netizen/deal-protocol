/**
 * 全仓唯一 Canonical 标准类目真源（架构根治第 1 刀）。
 *
 * 收敛现存 9 个物理来源面（DB 标准类目 category_configs / DB 模板 ammo_templates /
 * 官方弹药 OFFICIAL_AMMO / 静态四表 / 行业指南 INDUSTRY_GUIDES / 协议定义 /
 * UI 预置胶囊 / 自由文本分类器 / 语音与聊天映射）的全部类目名与别名：
 * 同一业务只保留一个 Canonical ID，全部旧 ID 与历史中文字符串保留为别名入口，
 * 库内历史行不删（宠物双 ID 走既有 merged_into_ammo_id 归并口径）。
 *
 * 路由优先级（确定性、与输入形式无关）：
 * 1) 精确别名（归一化后全等）→ 2) 强意图关键词（设计/适老/养老/陪诊/装机/宠物…先行于泛词）
 * → 3) 长别名子串包含 → 4) 泛词兜底关键词；无命中回 null，绝不强塞类目。
 * 六圈定位：L2-M2 业务核心底座；宪法对照：#1 底座优先（类目真源落 base 纯核）、
 * #2 接口保守（旧字符串只增别名入口不改义）、#10 降级（无命中回 null 由调用方透传）。
 */

import { ELDER_COMPANION_SCHEMA, ERRAND_SCHEMA, HOME_ORGANIZING_SCHEMA, HOUSEKEEPING_SCHEMA, PET_CARE_SCHEMA } from "./category-schemas/home";
import { AGING_RETROFIT_SCHEMA, APPLIANCE_REPAIR_SCHEMA, PC_ASSEMBLY_SCHEMA, RENOVATION_SCHEMA } from "./category-schemas/repair";
import { CARE_COMPANION_SCHEMA, COMPANION_SCHEMA, MASSAGE_SCHEMA, MEETUP_SCHEMA } from "./category-schemas/people";
import { COPYWRITING_SCHEMA, DESIGN_SERVICE_SCHEMA, VIDEO_EDITING_SCHEMA } from "./category-schemas/online";

export type CanonicalCategoryId =
  | "elder_companion"
  | "housekeeping"
  | "care_companion"
  | "aging_retrofit"
  | "appliance_repair"
  | "renovation"
  | "design_service"
  | "errand"
  | "pc_assembly"
  | "home_organizing"
  | "pet_care"
  | "massage"
  | "meetup"
  | "companion"
  | "video_editing"
  | "copywriting";

export interface CanonicalCategory {
  id: CanonicalCategoryId;
  /** 标准中文名（唯一展示名；旧名全部进 aliases）。 */
  name: string;
  /** 全部历史别名入口：旧类目名、旧 ammoId、官方弹药键、四表行名、UI 预置名。 */
  aliases: readonly string[];
  /** 归并前的历史 ammoId（兼容检索；不删数据行，宠物双 ID 同住一类）。 */
  legacyAmmoIds: readonly string[];
  /** 纯线上交付类目（UI 预置与 interpret 路由可据此绑定 onlineOnly）。 */
  onlineOnly?: boolean;
}

export const CANONICAL_CATEGORIES: readonly CanonicalCategory[] = [
  {
    id: "elder_companion",
    name: "居家轻养老陪伴",
    aliases: ["居家轻养老陪伴", "轻养老陪伴", "轻养老", "养老陪伴", "居家养老", "长辈陪伴", "老人陪伴", "陪老人", "陪长辈", "照护长辈", "长辈照护"],
    legacyAmmoIds: [],
  },
  {
    id: "housekeeping",
    name: "家政保洁",
    aliases: ["家政保洁", "家政", "保洁", "打扫", "做卫生", "扫地", "擦玻璃", "深度保洁", "日常保洁", "精致家政", "厨师·上门做饭", "上门做饭", "搬家", "housekeeping", "housekeeping-v1"],
    legacyAmmoIds: ["housekeeping-v1"],
  },
  {
    id: "care_companion",
    name: "看护陪诊",
    aliases: ["看护陪诊", "医疗陪护", "陪护看护", "陪诊陪护", "陪诊", "陪护", "看护", "护工", "照护", "康复护理", "care-companion-v1", "care_companion", "就医陪诊", "陪同看病", "陪同就医"],
    legacyAmmoIds: ["care-companion-v1"],
  },
  {
    id: "aging_retrofit",
    name: "适老维修",
    aliases: ["适老维修", "适老改造", "居家适老改造", "无障碍改造", "防滑改造", "扶手安装", "aging_retrofit"],
    legacyAmmoIds: [],
  },
  {
    id: "appliance_repair",
    name: "家电维修",
    aliases: ["家电维修", "维修", "修空调", "空调维修", "洗衣机维修", "冰箱维修", "油烟机维修", "修洗衣机", "修冰箱", "修油烟机", "水电维修", "热水器维修", "appliance_repair", "APPLIANCE_REPAIR", "appliance-repair-v1"],
    legacyAmmoIds: ["appliance-repair-v1"],
  },
  {
    id: "renovation",
    name: "装修维修",
    aliases: ["装修维修", "装修", "装修施工", "水电改造", "刷墙", "吊顶", "铺砖", "木工", "电工", "施工改造", "renovation", "renovation-v1"],
    legacyAmmoIds: ["renovation-v1"],
  },
  {
    id: "design_service",
    name: "设计服务",
    aliases: ["设计服务", "平面设计", "海报设计", "logo设计", "Logo设计", "logo", "视觉设计", "品牌设计", "包装设计", "设计", "design_service"],
    legacyAmmoIds: [],
    onlineOnly: true,
  },
  {
    id: "errand",
    name: "同城跑腿",
    aliases: ["同城跑腿", "跑腿代办", "跑腿", "代买", "取送", "帮取", "同城配送", "送文件", "送花", "errand", "errand-v1"],
    legacyAmmoIds: ["errand-v1"],
  },
  {
    id: "pc_assembly",
    name: "电脑装机维修",
    aliases: ["电脑装机维修", "电脑装机", "装机", "电脑维修", "笔记本维修", "清灰换硅脂", "系统重装", "pc_assembly", "pc-assembly-v1"],
    legacyAmmoIds: ["pc-assembly-v1"],
  },
  {
    id: "home_organizing",
    name: "全屋整理收纳",
    aliases: ["全屋整理收纳", "整理收纳", "收纳整理", "衣柜收纳", "厨房收纳", "搬家收纳", "断舍离", "收纳", "home_organizing", "home-organizing-v1"],
    legacyAmmoIds: ["home-organizing-v1"],
  },
  {
    id: "pet_care",
    name: "宠物寄养喂养",
    aliases: ["宠物寄养喂养", "宠物寄养", "寄养", "猫咪寄养", "狗狗寄养", "家庭寄养", "宠物托养", "上门喂猫", "喂猫", "宠物喂养", "遛狗", "遛狗遛弯", "pet_care", "pet-care-v1", "pet-boarding-v1", "pet_boarding", "PET_BOARDING", "pet-boarding"],
    legacyAmmoIds: ["pet-care-v1", "pet-boarding-v1"],
  },
  {
    id: "massage",
    name: "上门按摩",
    aliases: ["上门按摩", "按摩", "按摩推拿", "按摩推拿服务", "推拿", "理疗", "肩颈调理", "足疗", "massage", "massage-v1"],
    legacyAmmoIds: ["massage-v1"],
  },
  {
    id: "meetup",
    name: "组局社交",
    aliases: ["组局社交", "组局搭子", "组局", "约局", "羽毛球约局", "羽毛球", "桌游", "拼桌", "剧本杀", "饭局", "麻将", "夜骑巡航", "夜爬登山", "登山", "篮球", "乒乓球", "跑步", "钓鱼", "meetup", "meetup-social-v1", "social"],
    legacyAmmoIds: ["meetup-social-v1"],
  },
  {
    id: "companion",
    name: "陪伴交友",
    aliases: ["陪伴交友", "陪玩", "陪玩社交", "交友", "约会", "摄影师约拍", "约拍", "摄影", "约拍写真", "陪逛", "陪聊天", "聊天陪伴", "companion", "companion-v1", "dating", "escort"],
    legacyAmmoIds: ["companion-v1"],
  },
  {
    id: "video_editing",
    name: "视频剪辑",
    aliases: ["视频剪辑", "剪辑短视频", "短视频剪辑", "短视频", "视频制作", "剪辑", "video_editing"],
    legacyAmmoIds: [],
    onlineOnly: true,
  },
  {
    id: "copywriting",
    name: "文案写作",
    aliases: ["文案写作", "写文案", "品牌文案", "文案", "copywriting"],
    legacyAmmoIds: [],
    onlineOnly: true,
  },
];

const BY_ID: ReadonlyMap<string, CanonicalCategory> = new Map(CANONICAL_CATEGORIES.map((c) => [c.id, c]));

/** 归一化：小写 + 去空白/分隔标点，让 housekeeping-v1 / housekeeping_v1 / PET_BOARDING 同键。 */
export function normalizeCategoryKey(raw: string | null | undefined): string {
  return String(raw ?? "").trim().toLowerCase().replace(/[\s·\-_\/,，、.。:：;；()（）【】[\]]/g, "");
}

const ALL_SLOT_SCHEMAS = [
  HOUSEKEEPING_SCHEMA, ELDER_COMPANION_SCHEMA, ERRAND_SCHEMA, HOME_ORGANIZING_SCHEMA, PET_CARE_SCHEMA,
  AGING_RETROFIT_SCHEMA, APPLIANCE_REPAIR_SCHEMA, RENOVATION_SCHEMA, PC_ASSEMBLY_SCHEMA,
  CARE_COMPANION_SCHEMA, MASSAGE_SCHEMA, MEETUP_SCHEMA, COMPANION_SCHEMA,
  DESIGN_SERVICE_SCHEMA, VIDEO_EDITING_SCHEMA, COPYWRITING_SCHEMA,
];

/** Canonical 标准槽位键索引（归一键 → 标准 key）；供精确 key 短路判定（第 2 刀）。 */
const CANONICAL_SLOT_KEY_INDEX: ReadonlyMap<string, string> = (() => {
  const m = new Map<string, string>();
  for (const s of ALL_SLOT_SCHEMAS) {
    for (const slot of s.slots) {
      const n = normalizeCategoryKey(slot.key);
      if (!m.has(n)) m.set(n, slot.key);
    }
  }
  return m;
})();

/** 命中 Canonical 标准槽位键则返回标准 key，否则 null（自由键继续走旧语义猜词）。 */
export function canonicalSlotKeyOf(rawKey: string | null | undefined): string | null {
  const k = String(rawKey ?? "").trim();
  if (!k) return null;
  return CANONICAL_SLOT_KEY_INDEX.get(normalizeCategoryKey(k)) ?? null;
}

/**
 * 历史语义槽名别名：标准键在旧去重口径中的组名——保住「同槽永只一条」的既有合并语义
 * （如 serviceItem 与旧 projectName 同属 service_item），同时让标准键不再被猜词误分。
 */
const CANONICAL_SLOT_LEGACY_ALIAS: Readonly<Record<string, string>> = {
  serviceitem: "service_item",
  scope: "service_item",
  caretype: "service_item",
  pickupaddress: "address_pickup",
  deliveryaddress: "address_delivery",
  hospital: "address",
  therapistpref: "gender_pref",
  deadline: "schedule_time",
};

/** Canonical 精确 key 短路槽名：标准键直落其去重组名；非标准键回 null 交旧链（hint 保留不动）。 */
export function canonicalSemanticSlotOf(rawKey: string | null | undefined): string | null {
  const key = canonicalSlotKeyOf(rawKey);
  if (!key) return null;
  return CANONICAL_SLOT_LEGACY_ALIAS[normalizeCategoryKey(key)] ?? key;
}

function categoryById(id: string): CanonicalCategory | null {
  return BY_ID.get(id) ?? null;
}

/** 按 Canonical ID 取标准类目（未知回 null）。 */
export function getCanonicalCategory(id: string): CanonicalCategory | null {
  return categoryById(id) ?? resolveCanonicalCategory(id);
}

/** 精确别名索引（含 id/name/全部 aliases 与历史 ammoId），归一同键。 */
const EXACT_INDEX: ReadonlyMap<string, CanonicalCategory> = (() => {
  const m = new Map<string, CanonicalCategory>();
  for (const cat of CANONICAL_CATEGORIES) {
    for (const key of [cat.id, cat.name, ...cat.aliases, ...cat.legacyAmmoIds]) {
      const norm = normalizeCategoryKey(key);
      if (norm && !m.has(norm)) m.set(norm, cat);
    }
  }
  return m;
})();

/**
 * 强意图关键词规则（按序首命中）：具体意图先于泛词，
 * 保证「设计海报/适老改造/轻养老/电脑装机/收纳整理」不被泛词（维修/陪伴/家政）抢占。
 * 关键词均已归一化形态（无空格小写），与输入同口径子串匹配。
 */
const KEYWORD_RULES: ReadonlyArray<readonly [CanonicalCategoryId, readonly string[]]> = [
  ["design_service", ["平面设计", "海报设计", "logo", "设计海报", "做海报", "视觉设计", "品牌设计", "包装设计", "海报"]],
  ["aging_retrofit", ["适老", "无障碍改造", "防滑改造", "扶手安装", "浴室改造"]],
  ["elder_companion", ["居家轻养老", "轻养老", "养老陪伴", "长辈陪伴", "陪老人", "老人陪伴", "陪长辈", "照护长辈", "居家养老"]],
  ["care_companion", ["陪诊", "护工", "陪护", "看护", "医疗陪护", "康复护理", "陪同就医", "医院陪同", "就医陪诊", "陪同看病"]],
  ["pc_assembly", ["电脑装机", "装机", "电脑维修", "笔记本维修", "清灰换硅脂", "系统重装"]],
  ["pet_care", ["宠物寄养", "寄养", "宠物喂养", "上门喂猫", "遛狗", "宠物托养"]],
  ["home_organizing", ["全屋整理", "收纳整理", "衣柜收纳", "厨房收纳", "搬家收纳", "断舍离", "整理收纳"]],
  ["video_editing", ["视频剪辑", "短视频", "剪辑视频", "视频制作"]],
  ["copywriting", ["文案写作", "写文案", "品牌文案"]],
  ["massage", ["上门按摩", "按摩推拿", "推拿", "理疗", "肩颈"]],
  ["errand", ["同城跑腿", "跑腿代办", "取送件", "同城配送"]],
  ["companion", ["陪玩", "陪伴交友", "约拍", "约会", "陪逛", "陪聊天"]],
  ["meetup", ["组局", "约局", "桌游", "剧本杀", "拼桌", "羽毛球", "麻将"]],
  ["renovation", ["装修", "水电改造", "刷墙", "吊顶", "铺砖"]],
  ["appliance_repair", ["家电维修", "修空调", "空调维修", "洗衣机", "冰箱", "油烟机"]],
  ["housekeeping", ["家政", "保洁", "打扫", "做卫生", "上门做饭"]],
  ["appliance_repair", ["维修"]],
];

/**
 * 唯一 Canonical 解析入口：任意历史类目名/ID/自由短文本 → 标准类目对象（无命中回 null）。
 * 同一输入任意次调用结果恒定；不抛错、不强塞。
 */
export function resolveCanonicalCategory(input: string | null | undefined): CanonicalCategory | null {
  const raw = String(input ?? "").trim();
  if (!raw) return null;
  const norm = normalizeCategoryKey(raw);
  if (!norm) return null;

  const exact = EXACT_INDEX.get(norm);
  if (exact) return exact;

  for (const [id, keywords] of KEYWORD_RULES) {
    if (keywords.some((k) => norm.includes(k))) return categoryById(id);
  }

  // 长别名子串包含（仅 ≥3 归一长度的别名参与，短词只作精确命中，避免泛词误伤）
  let best: { cat: CanonicalCategory; len: number } | null = null;
  for (const cat of CANONICAL_CATEGORIES) {
    for (const alias of [cat.name, ...cat.aliases]) {
      const a = normalizeCategoryKey(alias);
      if (a.length >= 3 && norm.includes(a) && (!best || a.length > best.len)) {
        best = { cat, len: a.length };
      }
    }
  }
  return best?.cat ?? null;
}
