/** 批19A 三大民生官方品类必须同时登记种子模板 + 结构化定价配置（/services 目录数据源）。 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

test("批19A 三大官方品类种子齐备", () => {
  const seed = readFileSync(join(process.cwd(), "scripts", "seed-local-v2.ts"), "utf8");
  for (const id of ["pc-assembly-v1", "home-organizing-v1", "pet-care-v1"]) {
    assert.ok(seed.includes(`"${id}"`), id);
    assert.ok(seed.includes(`ammoId: "${id}"`), id);
  }
  assert.ok(seed.includes('"电脑装机维修"'));
  assert.ok(seed.includes('"全屋整理收纳"'));
  assert.ok(seed.includes('"宠物寄养喂养"'));
  assert.ok(seed.includes("warrantyDays: 15"));
  assert.ok(seed.includes("maintenanceCycleDays: 180"));
  assert.ok(seed.includes("maintenanceCycleDays: 30"));
});
