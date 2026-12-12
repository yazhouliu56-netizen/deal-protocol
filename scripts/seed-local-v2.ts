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
  ];
  for (const t of templates) {
    const { error } = await supabase.from("ammo_templates").upsert(
      {
        ammo_id: t.ammoId,
        category: t.category,
        version: t.version,
        definition: t,
        source: "seed",
        enabled: true,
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
