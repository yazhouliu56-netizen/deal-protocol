// @vitest-environment node
/** 4B 单 Tailwind 入口守卫：全仓只有根 globals.css 可有 tailwind 导入指令行（注释提及不算）。 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it, expect } from "vitest";

const root = process.cwd();
const directiveLines = (rel: string, prefix: string) =>
  readFileSync(path.join(root, rel), "utf-8")
    .split(/\r?\n/)
    .filter((l) => l.trim().startsWith(prefix)).length;

describe("Tailwind 单入口（4B P2-1）", () => {
  it("根 globals 恰好一份 tailwind 导入指令", () => {
    expect(directiveLines("src/app/globals.css", '@import "tailwindcss"')).toBe(1);
  });

  it("demo globals 无第二次 tailwind 导入与 @source 指令（仅作用域纯 CSS）", () => {
    expect(directiveLines("src/app/demo/globals.css", '@import "tailwindcss"')).toBe(0);
    expect(directiveLines("src/app/demo/globals.css", "@source")).toBe(0);
    const demo = readFileSync(path.join(root, "src/app/demo/globals.css"), "utf-8");
    expect(demo).toContain(".oto-app");
  });
});
