/**
 * 本地种子脚本 v2（面向现行主链 demands/profiles/category_configs）。
 *
 * 幂等：重复运行只会补齐/重置测试账号，不重复建号、不重复插配置。
 * 写入两个可直接登录的测试账号（带 FULL 实名四要素 + 信用分）：
 *   - 需求方 demander.local@oto.test / LocalTest123!
 *   - 服务者 provider.local@oto.test / LocalTest456!
 * 前提：本地 Supabase 已启动（npx supabase start），.env.local 指向本地实例。
 * 用法：npm run db:seed:local
 *
 * 数据隔离纪律（8A）：本脚本只写账号/类目/模板，从不写 demands 测试单；
 * 调试单如需造数必须走临时脚本并在测后按 id 清理，标题含「调试/E2E/冒烟」者
 * 会被服务方大厅查询过滤，不得污染真实用户列表。
 */
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";

function loadEnvLocal(): Record<string, string> {
  const out: Record<string, string> = {};
  try {
    for (const line of readFileSync(".env.local", "utf8").split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z][A-Z0-9_]*)\s*=\s*(.*)$/);
      if (m) out[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
    }
  } catch {
    /* 无 .env.local 时回落 process.env */
  }
  return out;
}

const env = { ...loadEnvLocal(), ...process.env };
const url = env.NEXT_PUBLIC_SUPABASE_URL;
const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !serviceKey) {
  console.error("[seed-v2] 缺少 NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY（.env.local）");
  process.exit(1);
}
if (!/^(http:\/\/)?(127\.0\.0\.1|localhost)(:\d+)?$/.test(url.replace(/\/$/, ""))) {
  console.error("[seed-v2] 拒绝执行：当前 SUPABASE_URL 不是本地地址，已中止（种子脚本只许写本地库）");
  process.exit(1);
}

const supabase = createClient(url, serviceKey, {
  auth: { persistSession: false, autoFetchToken: false },
});

interface TestAccount {
  email: string;
  password: string;
  name: string;
  phone: string;
  /** 3A 双身份：普通账号 both（解析层展开双身份）；管理员账号 role=admin（显式管理员，isAdminProfile 识别） */
  role: string;
  rolesJson: string;
  creditScore: number;
  idNumber: string;
  presetSkills: string[];
  presetRiskTier: "low" | "medium" | "high";
  bio: string;
}

const ACCOUNTS: TestAccount[] = [
  {
    email: "demander.local@oto.test",
    password: "LocalTest123!",
    name: "测试需求方阿珍",
    phone: "13000000001",
    role: "both",
    rolesJson: JSON.stringify(["CUSTOMER", "PROVIDER"]),
    creditScore: 100,
    idNumber: "110101199001011234",
    presetSkills: ["日常保洁", "收纳整理"],
    presetRiskTier: "low",
    bio: "本地测试需求方（双身份），兼职保洁收纳",
  },
  {
    email: "provider.local@oto.test",
    password: "LocalTest456!",
    name: "测试师傅阿强",
    phone: "13000000002",
    role: "both",
    rolesJson: JSON.stringify(["CUSTOMER", "PROVIDER"]),
    creditScore: 92,
    idNumber: "110101199001011235",
    presetSkills: ["家电维修", "水电安装"],
    presetRiskTier: "medium",
    bio: "本地测试师傅（双身份），家电水电维修",
  },
  {
    // 13A 本地测试管理员：role=admin 显式管理员（isAdminProfile 经 role/roles 双路识别）
    email: "admin.local@oto.test",
    password: "LocalAdmin123!",
    name: "测试管理员",
    phone: "13000000003",
    role: "admin",
    rolesJson: JSON.stringify(["ADMIN", "CUSTOMER", "PROVIDER"]),
    creditScore: 100,
    idNumber: "110101199001011236",
    presetSkills: [],
    presetRiskTier: "low",
    bio: "本地测试管理员（13A 预置）",
  },
];

const CATEGORIES: Array<{ category: string; risk_tier: string }> = [
  { category: "家政", risk_tier: "low" },
  { category: "交友", risk_tier: "high" },
  { category: "按摩", risk_tier: "medium" },
  { category: "医疗陪护", risk_tier: "high" },
];

async function ensureAuthUser(acc: TestAccount): Promise<string> {
  const { data: list, error: listErr } = await supabase.auth.admin.listUsers({
    page: 1,
    perPage: 1000,
  });
  if (listErr) throw new Error(`listUsers 失败: ${listErr.message}`);
  const existing = list.users.find((u) => u.email === acc.email);
  if (existing) {
    const { error } = await supabase.auth.admin.updateUserById(existing.id, {
      password: acc.password,
      email_confirm: true,
      user_metadata: { name: acc.name, phone: acc.phone, role: acc.role },
    });
    if (error) throw new Error(`重置密码失败(${acc.email}): ${error.message}`);
    return existing.id;
  }
  const { data, error } = await supabase.auth.admin.createUser({
    email: acc.email,
    password: acc.password,
    email_confirm: true,
    user_metadata: { name: acc.name, phone: acc.phone, role: acc.role },
  });
  if (error || !data.user) throw new Error(`建号失败(${acc.email}): ${error?.message}`);
  return data.user.id;
}

async function main(): Promise<void> {
  const nowIso = new Date().toISOString();

  for (const acc of ACCOUNTS) {
    const userId = await ensureAuthUser(acc);
    const { error } = await supabase.from("profiles").upsert(
      {
        id: userId,
        name: acc.name,
        email: acc.email,
        phone: acc.phone,
        role: acc.role,
        roles: acc.rolesJson,
        credit_score: acc.creditScore,
        balance: 0,
        verification_status: "approved",
        verification_real_name: acc.name,
        verification_id_number: acc.idNumber,
        phone_verified_at: nowIso,
        face_verified_at: nowIso,
        accepts_custom: true,
        vehicle: "twoWheel",
        bio: acc.bio,
        skills: acc.presetSkills,
        skills_risk_tier: acc.presetRiskTier,
        skills_gate: acc.presetRiskTier === "high" ? "CERT_REQUIRED" : "OPEN",
        skills_audited_at: nowIso,
        // 批13 心跳：服务方账号置在线并落活跃时刻（matcher 僵尸过滤窗口内可命中）；其余账号不触碰 is_online
        ...(acc.email.startsWith("provider") ? { is_online: true } : {}),
        last_seen_at: nowIso,
      },
      { onConflict: "id" },
    );
    if (error) throw new Error(`profiles upsert 失败(${acc.email}): ${error.message}`);
    // protocols.demander_id 外键指向遗留 users 表——同步镜像行（本地手工建号不触发建号函数）
    const { error: userMirrorErr } = await supabase.from("users").upsert(
      {
        id: userId,
        phone: acc.phone,
        nickname: acc.name,
        role: "both",
        identity_verified: true,
        // 匹配池地理可见性（provider_categories 已有同坐标行；users 行同步便于 RPC 扩展路径）
        current_location: acc.email.startsWith("provider") ? "POINT(116.407 39.904)" : null,
      },
      { onConflict: "id" },
    );
    if (userMirrorErr) throw new Error(`users 镜像失败(${acc.email}): ${userMirrorErr.message}`);
    console.log(`[seed-v2] account ready: ${acc.email} (role=${acc.role}, FULL 实名已置 approved)`);
  }

  for (const cat of CATEGORIES) {
    const { data: existing } = await supabase
      .from("category_configs")
      .select("id")
      .eq("category", cat.category)
      .maybeSingle();
    if (!existing) {
      const { error } = await supabase.from("category_configs").insert({
        category: cat.category,
        risk_tier: cat.risk_tier,
        schema_json: {
          core_fields: {
            location: { type: "geo", required: true },
            time_window: { type: "string", required: true },
          },
          category_fields: { note: { type: "string", required: false } },
        },
        response_mode: "grab_first",
      });
      if (error) throw new Error(`category_configs 插入失败(${cat.category}): ${error.message}`);
    }
    console.log(`[seed-v2] category ready: ${cat.category}`);
  }

  // 3A 预置行业模板落 ammo_templates（definition = IHolographicAmmoConfig 纯 JSON；
  // 读取时经 registerDynamicAmmo 重新装配，形状与 ammo/generate 模板降级一致）。
  const templates = [
    {
      ammoId: "housekeeping-v1",
      category: "家政保洁",
      version: "1.0.0",
      supplyCluster: "C2_IN_HOME",
      pricingModel: { kind: "HOURLY", rateYuan: 60, minHours: 2 },
      fuzePolicy: { kind: "IMPACT_INHOME" },
      forwardHooks: [],
    },
    {
      ammoId: "meetup-social-v1",
      category: "组局社交",
      version: "1.0.0",
      supplyCluster: "C1_MOBILITY",
      pricingModel: { kind: "PER_SEAT", perSeatYuan: 80, minSeats: 2 },
      fuzePolicy: { kind: "IMPACT" },
      forwardHooks: [],
    },
    {
      ammoId: "appliance-repair-v1",
      category: "家电维修",
      version: "1.0.0",
      supplyCluster: "C2_IN_HOME",
      pricingModel: { kind: "FIXED", amountYuan: 150 },
      fuzePolicy: { kind: "IMPACT_INHOME" },
      forwardHooks: [],
    },
    // 5A 四大行业模板：风险档/资质门槛/传感器证据/资金模式按行业侧重真实分化（幂等 upsert）。
    {
      ammoId: "errand-v1",
      category: "同城跑腿",
      version: "1.0.0",
      supplyCluster: "C1_MOBILITY",
      pricingModel: { kind: "FIXED", amountYuan: 30 },
      fuzePolicy: { kind: "IMPACT" },
      forwardHooks: [],
      transferPolicy: { riskTier: "R1" },
      requiredSensors: ["GPS_GEOFENCE", "QR_SCAN_VERIFICATION"],
      fundingMode: "full_prepay",
      aliases: ["跑腿", "代买", "取送", "帮取", "同城配送"],
    },
    {
      ammoId: "care-companion-v1",
      category: "看护陪诊",
      version: "1.0.0",
      supplyCluster: "C2_IN_HOME",
      pricingModel: { kind: "HOURLY", rateYuan: 80, minHours: 2 },
      fuzePolicy: { kind: "IMPACT_INHOME" },
      forwardHooks: [],
      transferPolicy: { riskTier: "R3" },
      workerRequirement: {
        requiredCertificates: ["CARE_CERT"],
        isPoliceVerified: true,
        requiredIdentityLevel: "REAL_NAME",
      },
      requiredSensors: ["GPS_GEOFENCE", "WATERMARK_CAMERA", "REAL_TIME_AUDIO"],
      fundingMode: "milestone_staged",
      aliases: ["陪诊", "护工", "看护", "照护", "陪护"],
    },
    {
      ammoId: "renovation-v1",
      category: "装修维修",
      version: "1.0.0",
      supplyCluster: "C2_IN_HOME",
      pricingModel: { kind: "FIXED", amountYuan: 500 },
      fuzePolicy: { kind: "IMPACT_INHOME" },
      forwardHooks: [],
      transferPolicy: { riskTier: "R3" },
      workerRequirement: {
        requiredCertificates: ["ELECTRICIAN_CERT"],
        isPoliceVerified: true,
        requiredIdentityLevel: "REAL_NAME",
      },
      requiredSensors: ["WATERMARK_CAMERA", "GPS_GEOFENCE"],
      fundingMode: "milestone_staged",
      aliases: ["装修", "施工", "水电改造", "刷墙", "吊顶"],
    },
    {
      ammoId: "massage-v1",
      category: "上门按摩",
      version: "1.0.0",
      supplyCluster: "C2_IN_HOME",
      pricingModel: { kind: "HOURLY", rateYuan: 120, minHours: 1 },
      fuzePolicy: { kind: "IMPACT_INHOME" },
      forwardHooks: [],
      transferPolicy: { riskTier: "R2" },
      workerRequirement: {
        requiredCertificates: ["MASSAGE_THERAPIST_CERT"],
        requiredIdentityLevel: "REAL_NAME",
      },
      requiredSensors: ["GPS_GEOFENCE", "WATERMARK_CAMERA"],
      fundingMode: "full_prepay",
      aliases: ["按摩", "推拿", "理疗"],
    },
    // 批19A 三大民生官方品类（考古遗珠官方化，自动收录 /services 攻略目录）
    {
      ammoId: "pc-assembly-v1",
      category: "电脑装机维修",
      version: "1.0.0",
      supplyCluster: "C2_IN_HOME",
      pricingModel: { kind: "FIXED", amountYuan: 150 },
      fuzePolicy: { kind: "IMPACT_INHOME" },
      forwardHooks: [],
      transferPolicy: { riskTier: "R2" },
      requiredSensors: ["WATERMARK_CAMERA"],
      fundingMode: "full_prepay",
      aliases: ["电脑装机", "装机", "主机组装", "电脑维修", "清灰换硅脂", "系统重装"],
    },
    {
      ammoId: "home-organizing-v1",
      category: "全屋整理收纳",
      version: "1.0.0",
      supplyCluster: "C2_IN_HOME",
      pricingModel: { kind: "HOURLY", rateYuan: 80, minHours: 2 },
      fuzePolicy: { kind: "IMPACT_INHOME" },
      forwardHooks: [],
      transferPolicy: { riskTier: "R1" },
      requiredSensors: ["WATERMARK_CAMERA"],
      fundingMode: "full_prepay",
      aliases: ["整理收纳", "收纳整理", "衣柜整理", "断舍离", "搬家收纳"],
    },
    {
      ammoId: "pet-care-v1",
      category: "宠物寄养喂养",
      version: "1.0.0",
      supplyCluster: "C2_IN_HOME",
      pricingModel: { kind: "HOURLY", rateYuan: 60, minHours: 1 },
      fuzePolicy: { kind: "IMPACT_INHOME" },
      forwardHooks: [],
      transferPolicy: { riskTier: "R1" },
      requiredSensors: ["WATERMARK_CAMERA"],
      fundingMode: "full_prepay",
      aliases: ["宠物寄养", "上门喂猫", "遛狗", "宠物喂养", "猫狗寄养"],
    },
    // 第3-2刀补入陪伴双模板（此前仅静态词表行；模板数组与下方配置对象同补，ammo_id upsert 幂等）
    {
      ammoId: "elder-companion-v1",
      category: "居家轻养老陪伴",
      version: "1.0.0",
      supplyCluster: "C2_IN_HOME",
      pricingModel: { kind: "HOURLY", rateYuan: 100, minHours: 1 },
      fuzePolicy: { kind: "IMPACT_INHOME" },
      forwardHooks: [],
      transferPolicy: { riskTier: "R1" },
      requiredSensors: ["GPS_GEOFENCE", "WATERMARK_CAMERA"],
      fundingMode: "full_prepay",
      aliases: ["养老陪伴", "陪老人", "长辈陪伴", "居家养老", "轻养老"],
    },
    {
      ammoId: "companion-v1",
      category: "陪伴交友",
      version: "1.0.0",
      supplyCluster: "C1_MOBILITY",
      pricingModel: { kind: "HOURLY", rateYuan: 100, minHours: 1 },
      fuzePolicy: { kind: "IMPACT" },
      forwardHooks: [],
      transferPolicy: { riskTier: "R1" },
      requiredSensors: ["GPS_GEOFENCE"],
      fundingMode: "full_prepay",
      aliases: ["聊天陪伴", "陪伴交友", "线上陪聊", "陪玩", "陪逛"],
    },
  ];
  // 模块9 结构化配置（全站规则/引导/定价唯一权威源；与静态词表初始同口径，后台改库即生效）
  const TEMPLATE_CONFIGS: Record<string, { value_type: string; pricing_config: Record<string, unknown>; guide_questions: unknown[]; aliases: string[] }> = {
    "housekeeping-v1": {
      value_type: "functional",
      pricing_config: { minYuan: 120, maxYuan: 300, recYuan: 180, floorYuan: 60, unitMinutes: 120, warrantyDays: 7, maintenanceCycleDays: 30 },
      aliases: ["家政", "保洁", "清洁", "收纳", "做饭", "阿姨"],
      guide_questions: [
        { key: "scope", question: "保洁范围是哪里？", options: ["厨房深度保洁", "全屋保洁", "收纳整理"], required: true, widget: "chips", step: 1 },
        { key: "tools", question: "工具药剂谁准备？", options: ["自带工具", "对方提供"], required: false, widget: "toggle", step: 5 },
      ],
    },
    "meetup-social-v1": {
      value_type: "experiential",
      pricing_config: { minYuan: 80, maxYuan: 300, recYuan: 160, floorYuan: 40, unitMinutes: 120, experientialTiers: { comfort: 160, premium: 220, bespoke: 320 } },
      aliases: ["组局", "社交", "约局", "拼桌"],
      guide_questions: [
        { key: "activityType", question: "想组什么局？", options: ["桌游", "剧本杀", "观影", "饭局"], required: true, widget: "chips", step: 1 },
        { key: "peopleCount", question: "大概几个人？", options: [], required: true, step: 2 },
      ],
    },
    "appliance-repair-v1": {
      value_type: "functional",
      pricing_config: { minYuan: 120, maxYuan: 400, recYuan: 180, floorYuan: 60, unitMinutes: 120, warrantyDays: 15, maintenanceCycleDays: 180 },
      aliases: ["维修", "空调", "洗衣机", "冰箱", "热水器", "故障"],
      guide_questions: [
        { key: "fault", question: "是什么故障现象？", options: [], required: true, step: 1 },
        { key: "parts", question: "配件谁负责？", options: ["师傅带配件", "对方购配件"], required: false, widget: "chips", step: 2 },
      ],
    },
    "errand-v1": {
      value_type: "functional",
      pricing_config: { minYuan: 30, maxYuan: 80, recYuan: 45, floorYuan: 15, unitMinutes: 120 },
      aliases: ["跑腿", "代买", "取送", "帮取", "同城配送"],
      guide_questions: [
        { key: "pickupAddress", question: "从哪里取件？", options: [], required: true, step: 3 },
        { key: "deliveryAddress", question: "送到哪里？", options: [], required: true, step: 3 },
        { key: "itemInfo", question: "是什么物品？贵重或易碎吗？", options: ["普通物品", "一般贵重", "易碎品"], required: true, widget: "chips", step: 2 },
        { key: "contactMethod", question: "取件联系谁、怎么交接？", options: ["当面交接", "放驿站/前台", "电话联系我"], required: true, widget: "chips", step: 2 },
        { key: "deadline", question: "希望多久送到？", options: ["1小时内", "半天内", "当天内"], required: false, widget: "time_slot", step: 3 },
      ],
    },
    "care-companion-v1": {
      value_type: "hybrid",
      pricing_config: { minYuan: 180, maxYuan: 380, recYuan: 240, floorYuan: 90, unitMinutes: 240, maintenanceCycleDays: 30 },
      aliases: ["陪诊", "护工", "看护", "照护", "陪护"],
      guide_questions: [
        { key: "careType", question: "是日常照护、病人陪护还是术后康复？", options: ["日常照护", "病人陪护", "术后康复护理"], required: true, widget: "chips", step: 1 },
        { key: "patientInfo", question: "被照护人是什么情况？", options: [], required: true, step: 2 },
        { key: "hospital", question: "去哪家医院或哪个地址？", options: [], required: true, step: 3 },
        { key: "companionTime", question: "需要陪同的时段？", options: ["半天", "一天", "连续几天"], required: true, widget: "time_slot", step: 3 },
        { key: "preference", question: "对护工有什么偏好？", options: ["不限性别", "同性别优先", "有经验优先"], required: false, widget: "chips", step: 2 },
      ],
    },
    "renovation-v1": {
      value_type: "functional",
      pricing_config: { minYuan: 800, maxYuan: 20000, recYuan: 3000, floorYuan: 400, unitMinutes: 120, warrantyDays: 30, maintenanceCycleDays: 365 },
      aliases: ["装修", "施工", "水电改造", "刷墙", "吊顶"],
      guide_questions: [
        { key: "workArea", question: "施工部位和面积大概多大？", options: [], required: true, step: 2 },
        { key: "materials", question: "包工包料还是只做人工？", options: ["包工包料", "自带材料只人工", "现场商量"], required: true, widget: "chips", step: 2 },
        { key: "highRiskWork", question: "是否涉及高压电工或高空作业？", options: ["不涉及", "涉及高压电工", "涉及高空作业"], required: true, widget: "chips", step: 2 },
        { key: "warranty", question: "期望工期和质保怎么约？", options: ["一周内完工", "质保1年", "质保2年以上"], required: false, widget: "time_slot", step: 5 },
      ],
    },
    "massage-v1": {
      value_type: "experiential",
      pricing_config: { minYuan: 120, maxYuan: 240, recYuan: 160, floorYuan: 60, unitMinutes: 60, maintenanceCycleDays: 30, experientialTiers: { comfort: 160, premium: 220, bespoke: 320 } },
      aliases: ["按摩", "推拿", "理疗"],
      guide_questions: [
        { key: "serviceItem", question: "想做哪个项目？", options: ["肩颈调理", "全身推拿", "运动放松", "全身SPA"], required: true, widget: "chips", step: 1 },
        { key: "duration", question: "服务时长多久？", options: ["45分钟", "60分钟", "90分钟", "120分钟"], required: true, widget: "chips", step: 1 },
        { key: "contraindication", question: "有伤病或禁忌部位吗？", options: ["没有", "腰部不适", "颈部不适"], required: false, step: 2 },
        { key: "therapistPref", question: "对技师有什么偏好？", options: ["不限", "女性技师优先", "男性技师优先"], required: false, widget: "chips", step: 2 },
        { key: "supplies", question: "耗材谁准备？", options: ["技师自带耗材", "自己准备"], required: false, widget: "toggle", step: 5 },
      ],
    },
    "pc-assembly-v1": {
      value_type: "functional",
      pricing_config: { minYuan: 80, maxYuan: 500, recYuan: 150, floorYuan: 40, unitMinutes: 120, warrantyDays: 15, maintenanceCycleDays: 180 },
      aliases: ["电脑装机", "装机", "主机组装", "电脑维修", "清灰换硅脂", "系统重装"],
      guide_questions: [
        { key: "deviceType", question: "装机还是维修？设备类型是什么？", options: ["台式机装机", "笔记本维修", "清灰换硅脂", "系统重装"], required: true, widget: "chips", step: 1 },
        { key: "parts", question: "配件谁准备？", options: ["师傅自带配件", "我已购好配件", "现场商量"], required: true, widget: "chips", step: 2 },
        { key: "testRequired", question: "完工需要什么测试？", options: ["开机点亮测试", "跑分烤机测试", "系统重装并装驱动"], required: false, widget: "chips", step: 3 },
      ],
    },
    "home-organizing-v1": {
      value_type: "functional",
      pricing_config: { minYuan: 180, maxYuan: 600, recYuan: 300, floorYuan: 90, unitMinutes: 120, maintenanceCycleDays: 30 },
      aliases: ["整理收纳", "收纳整理", "衣柜整理", "断舍离", "搬家收纳"],
      guide_questions: [
        { key: "scope", question: "整理哪个区域？", options: ["全屋整理", "衣柜收纳", "厨房收纳", "搬家后归置"], required: true, widget: "chips", step: 1 },
        { key: "duration", question: "预计整理多久？", options: ["2小时", "半天", "一天"], required: true, widget: "chips", step: 1 },
        { key: "supplies", question: "收纳用品谁准备？", options: ["师傅自带收纳盒", "我已备好", "需要时现场买"], required: false, widget: "toggle", step: 3 },
      ],
    },
    "pet-care-v1": {
      value_type: "hybrid",
      pricing_config: { minYuan: 60, maxYuan: 300, recYuan: 120, floorYuan: 30, unitMinutes: 60, maintenanceCycleDays: 30 },
      aliases: ["宠物寄养", "上门喂猫", "遛狗", "宠物喂养", "猫狗寄养"],
      guide_questions: [
        { key: "petType", question: "是哪种宠物？", options: ["猫", "狗", "其他"], required: true, widget: "chips", step: 1 },
        { key: "careMode", question: "寄养还是上门？", options: ["寄养到师傅家", "上门喂养", "遛狗"], required: true, widget: "chips", step: 1 },
        { key: "feedingInfo", question: "喂养注意事项（如忌口/用药）？", options: [], required: false, step: 2 },
      ],
    },
    "elder-companion-v1": {
      value_type: "experiential",
      pricing_config: { minYuan: 100, maxYuan: 300, recYuan: 180, floorYuan: 50, unitMinutes: 60 },
      aliases: ["养老陪伴", "陪老人", "长辈陪伴", "居家养老", "轻养老"],
      guide_questions: [
        { key: "careType", question: "想要哪种陪伴？", options: ["聊天散步", "陪同外出", "日常照护协助"], required: true, widget: "chips", step: 1 },
        { key: "duration", question: "服务时长多久？", options: ["1小时", "2小时", "半天"], required: true, widget: "chips", step: 1 },
        { key: "note", question: "长辈的注意事项（如行动、饮食禁忌）？", options: [], required: false, step: 2 },
      ],
    },
    "companion-v1": {
      value_type: "experiential",
      pricing_config: { minYuan: 100, maxYuan: 300, recYuan: 150, floorYuan: 50, unitMinutes: 60 },
      aliases: ["聊天陪伴", "陪伴交友", "线上陪聊", "陪玩", "陪逛"],
      guide_questions: [
        { key: "playType", question: "想进行哪种陪伴？", options: ["线上聊天", "陪逛街", "陪看展", "运动搭子"], required: true, widget: "chips", step: 1 },
        { key: "duration", question: "服务时长多久？", options: ["1小时", "2小时", "半天"], required: true, widget: "chips", step: 1 },
        { key: "topic", question: "想聊的话题或活动偏好？", options: [], required: false, step: 2 },
      ],
    },
  };

  for (const t of templates) {
    const cfg = TEMPLATE_CONFIGS[t.ammoId];
    const { error } = await supabase.from("ammo_templates").upsert(
      {
        ammo_id: t.ammoId,
        category: t.category,
        version: t.version,
        definition: t,
        source: "seed",
        enabled: true,
        ...(cfg ? { value_type: cfg.value_type, pricing_config: cfg.pricing_config, guide_questions: cfg.guide_questions, aliases: cfg.aliases, lifecycle_status: "official" } : {}),
        updated_at: nowIso,
      },
      { onConflict: "ammo_id" },
    );
    if (error) throw new Error(`ammo_templates upsert 失败(${t.ammoId}): ${error.message}`);
    console.log(`[seed-v2] ammo template ready: ${t.ammoId}`);
  }

  // 匹配池可见性：provider_categories 行（RPC match_providers_nearby 按类目/在线/地理筛人）
  {
    const providerAcc = ACCOUNTS[1];
    const { data: existingPc } = await supabase
      .from("provider_categories")
      .select("id")
      .eq("user_id", await ensureAuthUser(providerAcc))
      .eq("category", "家政")
      .maybeSingle();
    if (!existingPc) {
      const { error: pcErr } = await supabase.from("provider_categories").insert({
        user_id: await ensureAuthUser(providerAcc),
        category: "家政",
        skills: providerAcc.presetSkills,
        is_online: true,
        last_seen_at: nowIso,
        current_location: "POINT(116.407 39.904)",
      });
      if (pcErr) throw new Error(`provider_categories 插入失败: ${pcErr.message}`);
    }
    console.log("[seed-v2] provider category ready: 家政 (provider 账号在线匹配池)");
  }

  console.log("[seed-v2] done.");
}

main().catch((e) => {
  console.error("[seed-v2] FAILED:", e instanceof Error ? e.message : String(e));
  process.exit(1);
});
