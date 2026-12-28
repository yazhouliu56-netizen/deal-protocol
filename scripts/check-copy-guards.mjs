/**
 * 拷贝守卫门禁（工程治理 P3 · 2026-12-28 老板裁决）：
 * 静态复刻两道 vitest 考卷的全部口径，把秒级拦截前移到 check:quick 与 pre-commit：
 * 1) 象形 Emoji 零回潮（同 src/components/workspace/emoji-scan.test.ts）：
 *    src/components/** 与 src/app/** 的 .ts/.tsx（排除 .test.）禁 U+1F000–U+1FAFF；
 * 2) 敏感词零命中（同 src/lib/feedback/sensitive-scan.test.ts）：
 *    src 全部非测试源码禁六个禁用词（词表拼接构造，防脚本自命中）。
 * 考卷本体保留：脚本是「门」，考卷是「记录」，两处口径必须同步修改。
 * 运行：node scripts/check-copy-guards.mjs
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PICTOGRAPH = /[\u{1F000}-\u{1FAFF}]/u;
// 同 sensitive-scan.test.ts 词表（拼接构造，避免本脚本自命中；改动须与考卷同步）
const BANNED = ["资金" + "池", "奖" + "池", "基" + "金", "抽" + "奖", "返" + "现", "瓜分" + "现金"];

function walk(dir, acc) {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) walk(full, acc);
    else if (/\.(ts|tsx)$/.test(name) && !name.includes(".test.")) acc.push(full);
  }
  return acc;
}

const offenders = [];
let emojiFiles = 0;
for (const base of ["src/components", "src/app"]) {
  for (const file of walk(path.join(root, base), [])) {
    emojiFiles += 1;
    if (PICTOGRAPH.test(readFileSync(file, "utf8"))) {
      offenders.push(`${path.relative(root, file)} :: 象形Emoji`);
    }
  }
}
let srcFiles = 0;
for (const file of walk(path.join(root, "src"), [])) {
  srcFiles += 1;
  const text = readFileSync(file, "utf8");
  for (const w of BANNED) {
    if (text.includes(w)) offenders.push(`${path.relative(root, file)} :: ${w}`);
  }
}

if (offenders.length > 0) {
  console.error(`[copy-guards] ✗ ${offenders.length} 处命中（emoji 面 ${emojiFiles} 文件 / 敏感词面 ${srcFiles} 文件）：`);
  for (const o of offenders.slice(0, 50)) console.error(`  - ${o}`);
  console.error("[copy-guards] 图标统一走 lucide-react 矢量组件，状态文案用纯净中文；禁用词见 sensitive-scan.test.ts。");
  process.exit(1);
}
console.log(`[copy-guards] PASS（象形 Emoji ${emojiFiles} 文件零命中 + 敏感词 ${srcFiles} 文件零命中，与双考卷同口径）`);
