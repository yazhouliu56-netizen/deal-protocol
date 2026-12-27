import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

/**
 * 批21 合规红线专项检查：src 用户可见代码（排除测试文件）零敏感词命中。
 * 词表拼接构造，避免本考卷自命中。
 */
const BANNED = ["资金" + "池", "奖" + "池", "基" + "金", "抽" + "奖", "返" + "现", "瓜分" + "现金"];

function walk(dir: string, out: string[]): void {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name)) out.push(p);
  }
}

describe("批21 敏感词全站清零（src）", () => {
  it("src 全部非测试源码零命中禁用词", () => {
    const files: string[] = [];
    walk(join(process.cwd(), "src"), files);
    const hits: string[] = [];
    for (const f of files) {
      const text = readFileSync(f, "utf8");
      for (const w of BANNED) {
        if (text.includes(w)) hits.push(`${f.replace(process.cwd(), "")} :: ${w}`);
      }
    }
    expect(hits).toEqual([]);
  });
});
