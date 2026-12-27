import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

/**
 * 22B Emoji 守护考卷：src/components/** 与 src/app/** 内象形区 Emoji（U+1F000–U+1FAFF）
 * 作为 UI 图标/状态文案零回潮——图标统一走 lucide-react 矢量组件，文案为纯净中文。
 * 排除测试文件（考卷本身允许以转义区间形式引用字符类）；用户聊天正文等运行时数据不在扫描面。
 */
const PICTOGRAPH = /[\u{1F000}-\u{1FAFF}]/u;

function collect(dir: string, acc: string[]): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      collect(full, acc);
    } else if (/\.(ts|tsx)$/.test(name) && !name.includes(".test.")) {
      acc.push(full);
    }
  }
  return acc;
}

describe("22B UI 象形 Emoji 零回潮守护", () => {
  it("src/components 与 src/app 无象形 Emoji 图标（测试文件除外）", () => {
    const root = process.cwd();
    const offenders: string[] = [];
    for (const base of ["src/components", "src/app"]) {
      for (const file of collect(join(root, base), [])) {
        const text = readFileSync(file, "utf-8");
        if (PICTOGRAPH.test(text)) {
          offenders.push(relative(root, file));
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});
