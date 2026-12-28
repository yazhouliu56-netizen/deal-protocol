/**
 * 迁移台账门禁（工程治理 P2 · 2026-12-28 老板裁决）：
 * 日期前缀 >= 20261214 的迁移文件必须登记进 docs/DEBT_CLEANUP_REGISTER.md
 * （云端迁移待办清单节，含文件名 + 云端状态），未登记者 fail。
 * 20261213 及以前存量文件豁免（既有范围登记见台账云端待办两处表述）。
 * 运行：node scripts/check-migrations-registered.mjs（check.mjs quick 相 + pre-commit 秒级静态组）。
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FLOOR = "20261214";
const REGISTER = path.join(root, "docs/DEBT_CLEANUP_REGISTER.md");

let ledger;
try {
  ledger = readFileSync(REGISTER, "utf8");
} catch {
  console.error("[migrations-registered] ✗ 台账不可读：docs/DEBT_CLEANUP_REGISTER.md");
  process.exit(1);
}

const files = readdirSync(path.join(root, "supabase/migrations"))
  .filter((f) => f.endsWith(".sql") && /^\d{8}_/.test(f) && f.slice(0, 8) >= FLOOR)
  .sort();
const missing = files.filter((f) => !ledger.includes(f));
if (missing.length > 0) {
  console.error(`[migrations-registered] ✗ ${missing.length} 份迁移未登记入 DEBT_CLEANUP_REGISTER.md：`);
  for (const f of missing) console.error(`  - ${f}`);
  console.error("[migrations-registered] 先在台账「云端迁移待办清单」登记文件名 + 云端状态（未上云/已上云日期），再提交。");
  process.exit(1);
}
console.log(`[migrations-registered] PASS（${files.length} 份 >=${FLOOR} 迁移全部在册）`);
