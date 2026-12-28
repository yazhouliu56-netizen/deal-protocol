/**
 * 单文件体积守卫（工程治理 P5 · 2026-12-28 老板裁决 D）：
 * src 非测试 .ts/.tsx 新文件硬顶 800 行，强制拆分保持精悍；
 * 存量巨文件按 RATCHET 基线锁定行数，只许缩减、禁止继续膨胀（基线为 2026-12-28 实测行数）。
 * 行数口径：以 "\n" 分行计数、末尾换行不计空行（CRLF/LF 同口径；与基线登记同法实测）。
 * 射程：仅 src/**（scripts/e2e 等 CLI 工具不在内）。基线下调后同步改小本表会收紧棘轮。
 * 运行：node scripts/check-file-size.mjs（check.mjs quick 相 + pre-commit 秒级静态组）。
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const LIMIT = 800;

// 存量巨文件棘轮基线（2026-12-28 实测；路径用 posix 相对形式适配 Windows）
const RATCHET = new Map([
  ["src/components/workspace/ContractWorkspace.tsx", 3108],
  ["src/components/workspace/AiDemandCabin.tsx", 2100],
  ["src/components/workspace/ProviderView.tsx", 1358],
  ["src/base/order/protocol-definitions.ts", 1124],
  ["src/components/workspace/DemanderView.tsx", 1008],
  ["src/components/workspace/ProtocolPreviewCard.tsx", 904],
  ["src/app/api/demands/route.ts", 900],
  ["src/components/shared/auth/AuthSheet.tsx", 862],
  ["src/base/order/wave.ts", 823],
  ["src/base/order/publish-draft.ts", 802],
]);

function walk(dir, acc) {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) walk(full, acc);
    else if (/\.(ts|tsx)$/.test(name) && !name.includes(".test.")) acc.push(full);
  }
  return acc;
}

const violations = [];
const files = walk(path.join(root, "src"), []);
for (const file of files) {
  const rel = path.relative(root, file).replace(/\\/g, "/");
  const text = readFileSync(file, "utf8");
  const lines = text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
  const cap = RATCHET.get(rel);
  if (cap !== undefined) {
    if (lines > cap) violations.push(`${rel}: ${lines} 行 > 棘轮基线 ${cap} 行（存量巨文件只许缩减）`);
  } else if (lines > LIMIT) {
    violations.push(`${rel}: ${lines} 行 > 新文件硬顶 ${LIMIT} 行（请拆分文件）`);
  }
}

if (violations.length > 0) {
  console.error(`[file-size] ✗ ${violations.length} 个文件超限（扫描 ${files.length} 文件）：`);
  for (const v of violations) console.error(`  - ${v}`);
  console.error("[file-size] 拆分巨文件或抽离新文件；存量文件缩减后可同步下调 RATCHET 基线收紧棘轮。");
  process.exit(1);
}
console.log(`[file-size] PASS（扫描 ${files.length} 文件：新文件 ≤${LIMIT} 行，存量巨文件 ${RATCHET.size} 个棘轮内）`);
