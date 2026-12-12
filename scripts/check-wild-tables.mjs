/**
 * 野表门禁（R8 · 用户裁决 2026-09-18；12 批升级 RLS 检查）：
 * 代码 `.from('X')` 的表必须在 supabase/migrations 里有 CREATE TABLE/VIEW 记录，
 * 否则 fail（contract_events 三断血训：schema 错位＋RLS 零策略＋零版本）。
 * 12 批新增：代码使用的每张表，其迁移必须出现 ENABLE ROW LEVEL SECURITY——
 * 存量缺口登记在 RLS_DEBT（只许减少不许增加，新表无豁免）。
 * 运行：node scripts/check-wild-tables.mjs（check.mjs quick 相内置，毫秒级纯静态）。
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// 已知债（R9 批次收编；新增野表一律拦截，不许再往此表加行）。
// R9 已收编：contract_events、payments（20260917_wild_tables_govern）、
// transactions、emergency_contacts、finance_transactions（20260917_r9_missing_tables）、
// withdrawals（码随表并入 M14，无表）、view_admin_stats（改服务端路由，无表）。
const ALLOWLIST = new Map([
  ["evidence_chain", "guarded legacy reads（try/catch），读 evidence_log 为准"],
  ["protocol_versions", "guarded legacy read（order-read try/catch）"],
]);

// RLS 存量债（12 批首检登记）：建表迁移未启用 RLS、靠 service_role/应用层鉴权运行的历史表。
// 规则：只许减少（补迁移 ENABLE 后从此表删除），新增表一律不在此列（必须自带 ENABLE）。
const RLS_DEBT = new Map([
  // @@RLS_DEBT_ENTRIES@@
]);

const CODE_EXT = /\.(ts|tsx|mjs|js|cjs)$/;
// storage.from("bucket") 是 Storage 桶非数据表（允许 storage 与 .from 间换行，见 upload.ts）。
const FROM_RE = /(?:(storage)\s*)?\.from\(\s*['"]([a-z_][a-z0-9_]*)['"]\s*\)/gs;
const CREATE_RE = /CREATE\s+(?:OR\s+REPLACE\s+)?(?:TABLE|VIEW)\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:public\.)?([a-z_][a-z0-9_]*)/gi;

const used = new Set();
(function walk(d) {
  for (const e of readdirSync(d, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name.startsWith(".")) continue;
    const p = path.join(d, e.name);
    if (e.isDirectory()) { walk(p); continue; }
    if (!CODE_EXT.test(e.name) || /\.test\./.test(e.name)) continue;
    const s = readFileSync(p, "utf8");
    for (const m of s.matchAll(FROM_RE)) {
      if (m[1] === "storage") continue;
      used.add(m[2]);
    }
  }
})(path.join(root, "src"));

const created = new Set();
const rlsEnabled = new Set();
const RLS_RE = /ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:public\.)?([a-z_][a-z0-9_]*)\s+ENABLE\s+ROW\s+LEVEL\s+SECURITY/gi;
for (const f of readdirSync(path.join(root, "supabase", "migrations"))) {
  if (!f.endsWith(".sql")) continue;
  const s = readFileSync(path.join(root, "supabase", "migrations", f), "utf8");
  for (const m of s.matchAll(CREATE_RE)) created.add(m[1].toLowerCase());
  for (const m of s.matchAll(RLS_RE)) rlsEnabled.add(m[1].toLowerCase());
}

const wild = [...used].filter((t) => !created.has(t) && !ALLOWLIST.has(t));
if (wild.length > 0) {
  console.error(`[wild-tables] ✗ 新增野表 ${wild.length} 个（代码用但迁移无建表记录）：${wild.join(", ")}`);
  console.error("[wild-tables] 先补 CREATE TABLE/VIEW 迁移再合入（R8 contract_events 血训）。");
  process.exit(1);
}
// RLS 检查（12 批）：代码使用的已建表必须在迁移中 ENABLE RLS（存量豁免见 RLS_DEBT 白名单，只减不增）。
const rlsMissing = [...used].filter((t) => created.has(t) && !rlsEnabled.has(t) && !RLS_DEBT.has(t));
if (rlsMissing.length > 0) {
  console.error(`[wild-tables] ✗ 未启用 RLS 的在用表 ${rlsMissing.length} 个（新建表必须自带 ENABLE ROW LEVEL SECURITY）：${rlsMissing.join(", ")}`);
  console.error("[wild-tables] 在新迁移中补 ALTER TABLE ... ENABLE ROW LEVEL SECURITY + 策略；历史豁免须登记 RLS_DEBT 并注明理由。");
  process.exit(1);
}
const known = [...used].filter((t) => !created.has(t));
const debtAlive = [...RLS_DEBT.keys()].filter((t) => used.has(t) && created.has(t) && !rlsEnabled.has(t));
console.log(`[wild-tables] PASS（已知债 ${known.length} 个已登记 R9；RLS 存量债 ${debtAlive.length} 张已登记，无新增野表/漏锁）`);
