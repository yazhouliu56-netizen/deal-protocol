/**
 * 全局 E2E 测试数据清理 CLI（Phase 2.1）
 * 用法：node scripts/e2e-db-cleanup.mjs [--dry-run] [--json]
 * 作用：调用 scripts/lib/e2e-db-cleanup.mjs 删除本地测试库受控测试数据（动态测试账号、
 *       历史 demand/protocol/evidence/admin_tasks 等），保留 3 个种子账号与种子配置/钱包/类目。
 * 幂等：连续执行两次，第二次应 0 删除 / 0 错误 / 0 残留（exit 0）。
 */
import { loadLocalEnv, createServiceClient, cleanupGlobalTestData } from "./lib/e2e-db-cleanup.mjs";

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const asJson = args.includes("--json");
const env = loadLocalEnv(process.cwd());
if (!env.NEXT_PUBLIC_SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
  console.log("[e2e-cleanup] SKIP: SUPABASE env 缺席（.env.local）");
  process.exit(0);
}
const svc = createServiceClient(env);
const res = await cleanupGlobalTestData(svc, { dryRun });
if (asJson) {
  console.log(JSON.stringify(res, null, 2));
} else {
  console.log(
    `[e2e-cleanup] mode=${res.mode} dryRun=${res.dryRun} deletedRows=${res.deletedTotal} errors=${res.errors.length} ${dryRun ? "pending" : "residue"}=${Object.keys(res.residue).length}`,
  );
  if (Object.keys(res.deleted).length) console.log("[e2e-cleanup] deleted=" + JSON.stringify(res.deleted));
  if (Object.keys(res.residue).length) {
    console.log(
      `[e2e-cleanup] ${dryRun ? "pending" : "residue"}=` + JSON.stringify(res.residue),
    );
  }
  for (const e of res.errors) console.log("CLEANUP_ERR " + e);
}
process.exit(res.ok ? 0 : 1);
