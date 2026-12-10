/**
 * 本地种子脚本 v2（面向现行主链 demands/profiles/category_configs）。
 *
 * 幂等：重复运行只会补齐/重置测试账号，不重复建号、不重复插配置。
 * 写入两个可直接登录的测试账号（带 FULL 实名四要素 + 信用分）：
 *   - 需求方 demander.local@oto.test / LocalTest123!
 *   - 服务者 provider.local@oto.test / LocalTest456!
 * 前提：本地 Supabase 已启动（npx supabase start），.env.local 指向本地实例。
 * 用法：npm run db:seed:local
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
  role: "demander" | "provider";
  rolesJson: string;
  creditScore: number;
  idNumber: string;
}

const ACCOUNTS: TestAccount[] = [
  {
    email: "demander.local@oto.test",
    password: "LocalTest123!",
    name: "测试需求方阿珍",
    phone: "13000000001",
    role: "demander",
    rolesJson: JSON.stringify(["CUSTOMER"]),
    creditScore: 100,
    idNumber: "110101199001011234",
  },
  {
    email: "provider.local@oto.test",
    password: "LocalTest456!",
    name: "测试师傅阿强",
    phone: "13000000002",
    role: "provider",
    rolesJson: JSON.stringify(["PROVIDER"]),
    creditScore: 92,
    idNumber: "110101199001011235",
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
        accepts_custom: acc.role === "provider",
        vehicle: "twoWheel",
      },
      { onConflict: "id" },
    );
    if (error) throw new Error(`profiles upsert 失败(${acc.email}): ${error.message}`);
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

  console.log("[seed-v2] done.");
}

main().catch((e) => {
  console.error("[seed-v2] FAILED:", e instanceof Error ? e.message : String(e));
  process.exit(1);
});
