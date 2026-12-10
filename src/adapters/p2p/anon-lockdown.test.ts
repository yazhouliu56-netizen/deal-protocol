import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

/**
 * Phase0 F-01 锁定考卷：p2p_broadcast 匿名权限迁移须满足三条——
 * 删三条 anon 放行策略、REVOKE anon/authenticated 全量权限、
 * 不得再出现任何给 anon/authenticated 的 GRANT 放行语句。
 */
const here = dirname(fileURLToPath(import.meta.url));
const sql = readFileSync(
  join(here, "../../../supabase/migrations/20261210_p2p_anon_lockdown.sql"),
  "utf8",
).toLowerCase();

test("Phase0 F-01: 迁移删除三条 p2p anon 放行策略", () => {
  for (const name of ["p2p anon read", "p2p anon insert", "p2p anon update"]) {
    assert.ok(
      sql.includes(`drop policy if exists "${name}"`),
      `missing DROP POLICY for ${name}`,
    );
  }
});

test("Phase0 F-01: 迁移撤销 anon/authenticated 全量权限", () => {
  assert.ok(
    sql.includes("revoke all on public.p2p_broadcast from anon, authenticated"),
    "missing REVOKE ALL ... FROM anon, authenticated",
  );
});

test("Phase0 F-01: 迁移不给 anon/authenticated 任何 GRANT 放行", () => {
  const grantLines = sql
    .split("\n")
    .filter((l) => /^\s*grant\s/.test(l) && !l.trim().startsWith("--"));
  for (const line of grantLines) {
    assert.ok(!/\banon\b/.test(line), `anon grant slipped in: ${line}`);
    assert.ok(!/\bauthenticated\b/.test(line), `authenticated grant slipped in: ${line}`);
  }
});
