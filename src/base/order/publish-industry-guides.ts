/**
 * 行业深度引导规则层（第2A刀由 publish-draft 抽离减负）。
 * 纯数据 + 纯函数：场景关键词命中、引导问题、分期模板与人话权责/违约条文。
 * 冷启动类目补全三条红线：禁私自垫资、不含侵入性照护行为、不含高空/超重作业（每条 ≤80 字、≤4 条）。
 */
import type { GuidedWidgetKind, SuggestedStage } from "./publish-draft";

export interface IndustryGuide {
  key: string;
  scene: string;
  patterns: RegExp[];
  focusTags: string[];
  guided: Array<{
    key: string;
    question: string;
    options: string[];
    required: boolean;
    widget?: GuidedWidgetKind;
    step?: number;
    multiple?: boolean;
  }>;
  stages: SuggestedStage[];
  responsibilities: string[];
  breachNotes: string[];
  /** 11 批隐私敏感品类（身体隐私服务）：强制禁用完工对比照片，改时间打卡/完成确认核销。 */
  privacySensitive?: boolean;
}

export const INDUSTRY_GUIDES: IndustryGuide[] = [
  {
    key: "errand",
    scene: "同城跑腿",
    patterns: [/跑腿/, /代[买购]/, /取送/, /帮取/, /同城配送/, /送文件/, /送花/],
    focusTags: ["取送双址核销", "物品贵重与易碎申报", "超时赔付约定", "交接拍照凭证"],
    guided: [
      { key: "pickupAddress", question: "从哪里取件？", options: [], required: true, step: 3 },
      { key: "deliveryAddress", question: "送到哪里？", options: [], required: true, step: 3 },
      { key: "itemInfo", question: "是什么物品？贵重或易碎吗？", options: ["普通物品", "一般贵重", "易碎品"], required: true, widget: "chips", step: 2 },
      { key: "contactMethod", question: "取件联系谁、怎么交接？", options: ["当面交接", "放驿站/前台", "电话联系我"], required: true, widget: "chips", step: 2 },
      { key: "deadline", question: "希望多久送到？", options: ["1小时内", "半天内", "当天内"], required: false, widget: "time_slot", step: 3 },
    ],
    stages: [{ title: "取送交接", weightPct: 100, acceptance: "取件与送达双端核销拍照确认" }],
    responsibilities: ["跑腿员按约定时间取件并送达，交接时双端拍照核销", "贵重或易碎物品须提前申报，破损按申报约定处理", "不私自垫付购物款，确需代买须线上自付或走增项"],
    breachNotes: ["超时未送达按约定赔付", "物品丢失或损毁按申报价值与平台规则处理", "不含超重搬运，超重须另行协商增项后搬运"],
  },
  {
    key: "elder",
    scene: "居家轻养老陪伴",
    patterns: [/居家轻养老/, /养老陪伴/, /长辈陪伴/, /老人陪伴/, /陪老人散步/, /陪长辈/],
    focusTags: ["行动情况确认", "紧急联系人与安全边界", "居家禁忌预设", "全程留痕"],
    guided: [
      { key: "duration", question: "陪伴时长多久？", options: ["2小时", "半天", "一天", "连续多天"], required: true, widget: "time_slot", step: 1 },
      { key: "elder_mobility", question: "长辈行动情况如何？", options: ["可自理", "需搀扶", "坐轮椅", "卧床"], required: true, widget: "chips", step: 1 },
      { key: "care_focus", question: "照护重点是什么？", options: ["陪聊天散步", "协助起居", "陪诊陪检", "提醒吃药"], required: true, widget: "chips", step: 2 },
      { key: "home_rules", question: "居家禁忌", options: ["优先同性别服务者", "家中有宠物", "室内有人吸烟", "无电梯需爬楼", "不接受推销"], required: false, widget: "chips", step: 5, multiple: true },
    ],
    stages: [{ title: "上门陪伴服务", weightPct: 100, acceptance: "服务结束确认 + 家属评价" }],
    responsibilities: ["按约定陪伴范围服务并留存过程记录", "不私自垫付药费或购物款，须线上自付或走增项", "不含洗浴、扶抱、如厕及触碰分装药物等侵入行为"],
    breachNotes: ["无故迟到或爽约按规则赔付并计入信用", "不含高空爬梯与超重搬运，超出范围另行协商"],
  },
  {
    key: "care",
    scene: "看护陪诊",
    patterns: [/陪诊/, /护工/, /看护/, /照护/, /陪护/, /陪老人/],
    focusTags: ["到院离院打卡", "紧急联系人与安全边界", "资质经验与性别偏好", "全程留痕"],
    guided: [
      { key: "careType", question: "是日常照护、病人陪护还是术后康复？", options: ["日常照护", "病人陪护", "术后康复护理"], required: true, widget: "chips", step: 1 },
      { key: "patientInfo", question: "被照护人是什么情况？", options: [], required: true, step: 2 },
      { key: "hospital", question: "去哪家医院或哪个地址？", options: [], required: true, step: 3 },
      { key: "companionTime", question: "需要陪同的时段？", options: ["半天", "一天", "连续几天"], required: true, widget: "time_slot", step: 3 },
      { key: "preference", question: "对护工有什么偏好？", options: ["不限性别", "同性别优先", "有经验优先"], required: false, widget: "chips", step: 2 },
    ],
    stages: [
      { title: "到院打卡陪诊", weightPct: 40, acceptance: "到院定位打卡 + 陪诊过程记录确认" },
      { title: "结束交接", weightPct: 60, acceptance: "服务结束交接确认 + 家属评价" },
    ],
    responsibilities: ["护工按约定到院陪诊并实时打卡，紧急情况第一时间联系紧急联系人", "照护过程遵守人身安全边界，不越界接触贵重物品与隐私信息", "不私自垫付药费及购物款，须线上自付或走增项", "不含洗浴、扶抱、如厕及触碰分装药物等侵入行为"],
    breachNotes: ["无故迟到或爽约按规则赔付并计入信用", "涉及人身安全的争议以打卡与录音证据为准", "不含高空爬梯与超重搬运，超出范围另行协商"],
  },
  {
    key: "renovation",
    scene: "装修维修",
    patterns: [/装修/, /施工/, /水电改/, /刷墙/, /吊顶/, /铺砖/, /木工/, /电工/],
    focusTags: ["包工包料确认", "隐蔽工程验收", "闭水试验", "质保尾款", "高空高压资质"],
    guided: [
      { key: "workArea", question: "施工部位和面积大概多大？", options: [], required: true, step: 2 },
      { key: "materials", question: "包工包料还是只做人工？", options: ["包工包料", "自带材料只人工", "现场商量"], required: true, widget: "chips", step: 2 },
      { key: "highRiskWork", question: "是否涉及高压电工或高空作业？", options: ["不涉及", "涉及高压电工", "涉及高空作业"], required: true, widget: "chips", step: 2 },
      { key: "warranty", question: "期望工期和质保怎么约？", options: ["一周内完工", "质保1年", "质保2年以上"], required: false, widget: "time_slot", step: 5 },
    ],
    stages: [
      { title: "开工与隐蔽工程验收", weightPct: 40, acceptance: "隐蔽工程/水电完工拍照验收通过" },
      { title: "完工验收", weightPct: 40, acceptance: "闭水试验通过 + 整体完工确认" },
      { title: "质保尾款", weightPct: 20, acceptance: "质保期满无质量问题后支付尾款" },
    ],
    responsibilities: ["按约定范围与工艺施工，隐蔽工程封板前须验收确认", "包工包料范围内的材料质量由施工方负责并留存凭证", "不含高空爬梯与超重搬运，超出范围另行协商"],
    breachNotes: ["工期延误按约定赔付，未验收部分不得要求放款", "质保期内质量问题免费返修，尾款质保期满后支付", "不私自垫付材料或购物款，须线上自付或走增项"],
  },
  {
    key: "massage",
    scene: "上门按摩",
    patterns: [/按摩/, /推拿/, /理疗/, /肩颈/],
    focusTags: ["服务时长与项目", "身体禁忌声明", "资质与性别偏好", "隐私合规与SOS保障"],
    privacySensitive: true,
    guided: [
      { key: "serviceItem", question: "想做哪个项目？", options: ["肩颈调理", "全身推拿", "运动放松", "全身SPA"], required: true, widget: "chips", step: 1 },
      { key: "duration", question: "服务时长多久？", options: ["45分钟", "60分钟", "90分钟", "120分钟"], required: true, widget: "chips", step: 1 },
      { key: "contraindication", question: "有伤病或禁忌部位吗？", options: ["没有", "腰部不适", "颈部不适"], required: false, step: 2 },
      { key: "therapistPref", question: "对技师有什么偏好？", options: ["不限", "女性技师优先", "男性技师优先"], required: false, widget: "chips", step: 2 },
      { key: "supplies", question: "耗材谁准备？", options: ["技师自带耗材", "自己准备"], required: false, widget: "toggle", step: 5 },
    ],
    stages: [{ title: "服务完成", weightPct: 100, acceptance: "服务结束确认 + 双边评价" }],
    responsibilities: ["技师持证上门并按约定项目与时长服务，自带约定耗材", "严格遵守隐私与身体边界，突发不适立即停止并协助联系家属"],
    breachNotes: ["爽约按规则赔付并计入信用", "合规边界争议以录音与行程记录为准，SOS 通道全程可用"],
  },
  {
    key: "appliance",
    scene: "家电维修",
    patterns: [/维修/, /空调/, /洗衣机/, /冰箱/, /热水器/, /故障/],
    focusTags: ["故障现象描述", "配件归属确认", "保内保外判定"],
    guided: [
      { key: "fault", question: "是什么故障现象？", options: [], required: true, step: 1 },
      { key: "parts", question: "配件谁负责？", options: ["师傅带配件", "对方购配件"], required: false, widget: "chips", step: 2 },
    ],
    stages: [{ title: "上门检测维修", weightPct: 100, acceptance: "维修完成试机确认" }],
    responsibilities: ["师傅上门检测后报价确认再维修", "更换配件的归属与质保按约定执行", "不私自垫付配件或购物款，须线上自付或走增项"],
    breachNotes: ["检测后放弃维修仅支付上门检测费（约定为准）", "不含高空爬梯作业，超重部件须另行协商增项"],
  },
  {
    key: "housekeeping",
    scene: "家政保洁",
    patterns: [/保洁/, /家政/, /清洁/, /收纳/, /做饭/, /阿姨/],
    focusTags: ["到场保洁验收", "工具药剂自备", "贵重物品交代"],
    guided: [
      { key: "scope", question: "保洁范围是哪里？", options: ["厨房深度保洁", "全屋保洁", "收纳整理"], required: true, widget: "chips", step: 1 },
      { key: "tools", question: "工具药剂谁准备？", options: ["自带工具", "对方提供"], required: false, widget: "toggle", step: 5 },
    ],
    stages: [{ title: "上门并完工", weightPct: 100, acceptance: "完工拍照验收确认" }],
    responsibilities: ["按约定范围完成保洁并拍照留痕", "贵重物品提前交代，损坏按约定处理", "不私自垫付药费或购物款，须线上自付或走增项", "不含高空爬梯与超重搬运，超出范围另行协商"],
    breachNotes: ["验收不合格可要求返工一次", "不含高空作业，超出保洁范围另行协商增项"],
  },
];

export const GENERIC_GUIDE: IndustryGuide = {
  key: "generic",
  scene: "通用服务",
  patterns: [],
  focusTags: ["按约履约", "完工验收留痕"],
  guided: [
    { key: "specialReq", question: "还有没有其他特别要求或注意事项？", options: [], required: false, step: 5 },
    { key: "invoice", question: "需要开发票吗？", options: ["不需要", "需要发票"], required: false, widget: "toggle", step: 5 },
  ],
  stages: [{ title: "服务完成", weightPct: 100, acceptance: "验收确认后放款" }],
  responsibilities: ["按约定内容与时间履约并留存交付凭证", "不私自垫付药费或购物款，须线上自付或走增项"],
  breachNotes: ["爽约与违约按平台统一规则处理", "超出约定范围另行协商，不默认包含高空或超重搬运"],
};

/** 按类目+备注文本命中行业指南（自由文本，长尾回落通用）。 */
export function resolveIndustryGuide(corpus: string): IndustryGuide {
  const text = String(corpus ?? "");
  for (const g of INDUSTRY_GUIDES) {
    if (g.patterns.some((re) => re.test(text))) return g;
  }
  return GENERIC_GUIDE;
}

/** 在文本中找出第一个命中的行业指南（场景名直呼或关键词命中）。 */
export function matchIndustryInText(text: string): IndustryGuide | null {
  const t = String(text ?? "");
  if (!t) return null;
  for (const g of INDUSTRY_GUIDES) {
    if (t.includes(g.scene) || g.patterns.some((re) => re.test(t))) return g;
  }
  return null;
}
