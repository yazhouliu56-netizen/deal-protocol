/**
 * PROJECT_STATUS 自动头刷新（12 批）：回填日期、HEAD、声明用例数到 STATUS-AUTO 块。
 * 用例数为声明计数（test/it 声明条数，非实跑通过数）——实跑结果以当次门禁输出为准，本脚本只防头信息腐烂。
 * 用法：node scripts/sync-status-header.mjs（只改标记块内三行，人工正文不动）。
 */
import { execSync } from "node:child_process";
import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import path from "node:path";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([a-zA-Z]:)/, "$1")), "..");
const STATUS = path.join(root, "docs/PROJECT_STATUS.md");
const BEGIN = "<!-- STATUS-AUTO:BEGIN -->";
const END = "<!-- STATUS-AUTO:END -->";

function sh(cmd) {
  try {
    return execSync(cmd, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "";
  }
}

// --check 模式（裁决 E）：只读校验 STATUS-AUTO 头新鲜度，仅 warn、恒 exit 0 不拦截，
// 避免收官 docs(archive) 提交与状态刷新互为前置的鸡生蛋循环；挂在 pre-push 作提示。
if (process.argv.includes("--check")) {
  let doc = "";
  try {
    doc = readFileSync(STATUS, "utf8");
  } catch {
    console.warn("[sync-status] WARN: PROJECT_STATUS.md 不可读，跳过新鲜度检查");
    process.exit(0);
  }
  const m = doc.match(/HEAD `([0-9a-f]{7,40})`/);
  const autoSha = m?.[1] ?? "";
  const head = sh("git rev-parse HEAD");
  const head1 = sh("git rev-parse HEAD~1");
  const fresh = autoSha !== "" && (head.startsWith(autoSha) || (head1 !== "" && head1.startsWith(autoSha)));
  if (fresh) {
    console.log(`[sync-status] OK: STATUS-AUTO HEAD ${autoSha} 新鲜`);
  } else {
    console.warn(`[sync-status] WARN: STATUS-AUTO HEAD ${autoSha || "(缺失)"} 落后于当前 HEAD ${head.slice(0, 7)}，收官/发版前运行 node scripts/sync-status-header.mjs 刷新`);
  }
  process.exit(0);
}

function walk(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name.startsWith(".")) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.test\.tsx?$/.test(e.name)) out.push(p);
  }
  return out;
}

function countCases(files) {
  let n = 0;
  for (const f of files) {
    const s = readFileSync(f, "utf8");
    n += (s.match(/(?:^|\n)\s*(?:test|it)\s*\(/g) ?? []).length;
  }
  return n;
}

const vitestFiles = [
  ...walk(path.join(root, "src")).filter((p) => !/[\\/](base|adapters|ammo)[\\/]/.test(p)),
  ...(path.join(root, "tests") ? walk(path.join(root, "tests")) : []),
];
const otoFiles = ["src/base", "src/adapters", "src/ammo"].flatMap((d) => walk(path.join(root, d)));

const today = new Date().toISOString().slice(0, 10);
const head = sh("git rev-parse --short HEAD");
const subject = sh("git log -1 --format=%s");
const branch = sh("git branch --show-current");
const block = [
  BEGIN,
  `> 自动刷新头（sync-status-header.mjs 生成，勿手改）：日期 ${today} ｜ HEAD \`${head}\`（${subject}）｜ 分支 ${branch} ｜ 声明用例 vitest ${countCases(vitestFiles)} 条（${vitestFiles.length} 文件）+ node:test ${countCases(otoFiles)} 条（${otoFiles.length} 文件）`,
  END,
].join("\n");

let doc = readFileSync(STATUS, "utf8");
if (doc.includes(BEGIN) && doc.includes(END)) {
  doc = doc.replace(new RegExp(`${BEGIN}[\\s\\S]*?${END}`), block);
} else {
  const nl = doc.indexOf("\n");
  doc = doc.slice(0, nl + 1) + "\n" + block + "\n" + doc.slice(nl + 1);
}
writeFileSync(STATUS, doc, "utf8");
console.log(`[sync-status] header refreshed: ${today} @ ${head}`);
