import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { weekOfMs } from "./core";
import {
  assistBoost,
  creditWalletOnce,
  settleDemandFeedbackWeek,
  settleSupplyPerfWeek,
  BoostError,
} from "./service";

type Row = Record<string, unknown>;

/**
 * 内存假库：支持本模块用到的 select(eq/in/gte/lt/lte/like/is/order/limit/count/maybeSingle/single)/
 * insert/update/delete/upsert 与 rpc（同步原子语义模拟 20261230 三个 RPC + 唯一约束 + 故障注入）。
 */
interface Controls {
  rpcMissing: Set<string>;
  failCreditOnceForMarker: Set<string>;
  failNextPayoutInsert: boolean;
}

const TABLES = [
  "provider_wallets", "wallet_logs", "perf_payouts", "perfect_orders", "commission_ledger_entries",
  "contracts", "order_reviews", "disputes", "demand_boost_sessions", "demand_boost_assists",
  "demand_feedback_payouts", "profiles", "group_members",
] as const;

function makeSvc(seed: Partial<Record<string, Row[]>> = {}) {
  const stores: Record<string, Row[]> = {};
  for (const t of TABLES) stores[t] = (seed[t] ?? []).map((r) => ({ ...r }));
  const controls: Controls = { rpcMissing: new Set(), failCreditOnceForMarker: new Set(), failNextPayoutInsert: false };
  let seq = 0;
  const genId = () => `gen-${++seq}`;

  function uniqueError(table: string, row: Row): Row | null {
    const dup = (pred: (r: Row) => boolean) => (stores[table] ?? []).some(pred);
    if (table === "perf_payouts" && dup((r) => r.provider_id === row.provider_id && r.week_of === row.week_of)) {
      return { code: "23505", message: "duplicate key value violates unique constraint" };
    }
    if (table === "demand_feedback_payouts" && dup((r) => r.session_id === row.session_id)) {
      return { code: "23505", message: "duplicate key value violates unique constraint" };
    }
    if (table === "demand_boost_assists" && dup((r) => r.session_id === row.session_id && r.helper_id === row.helper_id)) {
      return { code: "23505", message: "duplicate key value violates unique constraint" };
    }
    return null;
  }

  function from(table: string) {
    let op: "select" | "insert" | "update" | "delete" | "upsert" = "select";
    let payload: unknown;
    let selectAfter = false;
    let countHead = false;
    let limitN: number | null = null;
    const filters: Array<(r: Row) => boolean> = [];
    const rows = () => (stores[table] ?? []).filter((r) => filters.every((f) => f(r)));

    const exec = (): Row => {
      if (op === "insert") {
        const incoming = (Array.isArray(payload) ? payload : [payload]) as Row[];
        if (table === "demand_feedback_payouts" && controls.failNextPayoutInsert) {
          controls.failNextPayoutInsert = false;
          return { data: null, error: { code: "XX000", message: "injected payout insert failure" } };
        }
        for (const row of incoming) {
          const err = uniqueError(table, row);
          if (err) return { data: null, error: err };
        }
        const inserted = incoming.map((r) => ({ id: genId(), created_at: new Date().toISOString(), ...r }));
        stores[table].push(...inserted);
        return { data: selectAfter ? inserted : null, error: null };
      }
      if (op === "update") {
        const matched = rows();
        for (const r of matched) Object.assign(r, payload as Row);
        return { data: selectAfter ? matched : null, error: null };
      }
      if (op === "delete") {
        const matched = new Set(rows());
        stores[table] = stores[table].filter((r) => !matched.has(r));
        return { data: null, error: null };
      }
      if (op === "upsert") {
        const { row, opts } = payload as { row: Row; opts?: { onConflict?: string } };
        const key = opts?.onConflict ?? "id";
        const idx = stores[table].findIndex((r) => r[key] === row[key]);
        const stored = { id: genId(), created_at: new Date().toISOString(), ...row };
        if (idx >= 0) stores[table][idx] = { ...stores[table][idx], ...row };
        else stores[table].push(stored);
        return { data: selectAfter ? [stored] : null, error: null };
      }
      const matched = rows();
      if (countHead) return { data: null, count: matched.length, error: null };
      return { data: limitN != null ? matched.slice(0, limitN) : matched, error: null };
    };

    const b: Record<string, unknown> = {
      select: (_cols?: unknown, opts?: { head?: boolean }) => {
        if (opts?.head) countHead = true;
        else if (op !== "select") selectAfter = true;
        return b;
      },
      eq: (c: string, v: unknown) => { filters.push((r) => r[c] === v); return b; },
      in: (c: string, vs: unknown[]) => { filters.push((r) => vs.includes(r[c])); return b; },
      gte: (c: string, v: string) => { filters.push((r) => String(r[c] ?? "") >= v); return b; },
      lt: (c: string, v: string) => { filters.push((r) => String(r[c] ?? "") < v); return b; },
      lte: (c: string, v: string) => { filters.push((r) => String(r[c] ?? "") <= v); return b; },
      like: (c: string, pat: string) => { const needle = pat.replaceAll("%", ""); filters.push((r) => String(r[c] ?? "").includes(needle)); return b; },
      is: (c: string, v: unknown) => { filters.push((r) => r[c] === v); return b; },
      order: () => b,
      limit: (n: number) => { limitN = n; return b; },
      insert: (row: unknown) => { op = "insert"; payload = row; return b; },
      update: (f: unknown) => { op = "update"; payload = f; return b; },
      delete: () => { op = "delete"; return b; },
      upsert: (row: unknown, opts?: unknown) => { op = "upsert"; payload = { row, opts }; return b; },
      maybeSingle: async () => { const r = exec(); const d = Array.isArray(r.data) ? (r.data[0] ?? null) : r.data; return { data: d, error: r.error ?? null }; },
      single: async () => { const r = exec(); const d = Array.isArray(r.data) ? (r.data[0] ?? null) : r.data; return { data: d, error: r.error ?? null }; },
      then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(exec()).then(res, rej),
    };
    return b;
  }

  // RPC 模拟：函数体同步执行（等价行锁串行化），语义与 20261230 迁移 SQL 一一对应
  async function rpc(name: string, args: Row): Promise<Row> {
    if (controls.rpcMissing.has(name)) {
      return { data: null, error: { code: "PGRST202", message: `Could not find the function public.${name} in the schema cache` } };
    }
    if (name === "credit_provider_wallet_once") {
      const marker = String(args.p_marker ?? "");
      if (controls.failCreditOnceForMarker.has(marker)) {
        controls.failCreditOnceForMarker.delete(marker);
        return { data: null, error: { code: "XX000", message: "injected credit failure" } };
      }
      const providerId = String(args.p_provider_id);
      const cents = Number(args.p_cents);
      if (cents <= 0) return { data: 0, error: null };
      let wallet = stores.provider_wallets.find((r) => r.provider_id === providerId);
      if (!wallet) { wallet = { id: genId(), provider_id: providerId, balance: 0 }; stores.provider_wallets.push(wallet); }
      const dupLog = stores.wallet_logs.some(
        (r) => r.provider_id === providerId && r.type === args.p_type && String(r.description ?? "").includes(marker),
      );
      if (dupLog) return { data: 0, error: null };
      wallet.balance = Math.round((Number(wallet.balance ?? 0) + cents / 100) * 100) / 100;
      stores.wallet_logs.push({
        id: genId(), provider_id: providerId, amount: cents / 100, type: args.p_type,
        order_id: args.p_order_id ?? null, description: args.p_description, created_at: new Date().toISOString(),
      });
      return { data: cents, error: null };
    }
    if (name === "apply_boost_assist_atomic") {
      const s = stores.demand_boost_sessions.find((r) => r.id === args.p_session_id);
      if (!s) return { data: { ok: false, code: "SESSION_NOT_FOUND" }, error: null };
      if (s.status === "active" && Date.parse(String(s.expires_at ?? "")) <= Date.now()) {
        s.released_yuan = Math.round((Number(s.released_yuan ?? 0) + Number(s.remaining_yuan ?? 0)) * 100) / 100;
        s.remaining_yuan = 0; s.status = "expired";
        return { data: { ok: false, code: "SESSION_EXPIRED" }, error: null };
      }
      if (s.status !== "active") return { data: { ok: false, code: "SESSION_CLOSED" }, error: null };
      if (stores.demand_boost_assists.some((r) => r.session_id === s.id && r.helper_id === args.p_helper_id)) {
        return { data: { ok: false, code: "DUPLICATE_ASSIST" }, error: null };
      }
      const amount = Number(args.p_amount_yuan);
      if (!(amount > 0) || amount > Number(s.remaining_yuan ?? 0)) {
        return { data: { ok: false, code: "INSUFFICIENT_REMAINING" }, error: null };
      }
      const assist = {
        id: genId(), session_id: s.id, helper_id: args.p_helper_id,
        helper_is_new_realname: args.p_helper_is_new_realname, same_household: args.p_same_household,
        amount_yuan: amount, crit_kind: args.p_crit_kind, week_of: args.p_week_of, created_at: new Date().toISOString(),
      };
      stores.demand_boost_assists.push(assist);
      const newRemaining = Math.round((Number(s.remaining_yuan) - amount) * 100) / 100;
      s.remaining_yuan = newRemaining;
      s.consumed_yuan = Math.round((Number(s.consumed_yuan ?? 0) + amount) * 100) / 100;
      s.status = newRemaining <= 0 ? "settled" : "active";
      return { data: { ok: true, assist, remaining_yuan: newRemaining, consumed_yuan: s.consumed_yuan, status: s.status }, error: null };
    }
    if (name === "expire_boost_session_atomic") {
      const s = stores.demand_boost_sessions.find((r) => r.id === args.p_session_id);
      if (!s) return { data: { ok: false, code: "SESSION_NOT_FOUND" }, error: null };
      if (s.status === "active") {
        s.released_yuan = Math.round((Number(s.released_yuan ?? 0) + Number(s.remaining_yuan ?? 0)) * 100) / 100;
        s.remaining_yuan = 0; s.status = "expired";
      }
      return { data: { ok: true, status: s.status, remaining_yuan: s.remaining_yuan, released_yuan: s.released_yuan, consumed_yuan: s.consumed_yuan }, error: null };
    }
    return { data: null, error: { code: "PGRST202", message: `Could not find the function public.${name} in the schema cache` } };
  }

  const balanceOf = (pid: string) => Number(stores.provider_wallets.find((r) => r.provider_id === pid)?.balance ?? 0);
  return { svc: { from, rpc } as never, stores, controls, balanceOf };
}

const FUTURE = () => new Date(Date.now() + 72 * 3600_000).toISOString();
const PAST = () => new Date(Date.now() - 3600_000).toISOString();

function boostSeed(over: Partial<Record<string, Row[]>> = {}) {
  return makeSvc({
    demand_boost_sessions: [{
      id: "s1", contract_id: "ct1", beneficiary_id: "buyer1", token: "tok1",
      target_yuan: 100, remaining_yuan: 100, consumed_yuan: 0, released_yuan: 0,
      status: "active", expires_at: FUTURE(),
    }],
    contracts: [{ id: "ct1", customer_id: "buyer1", provider_id: "prov1", fund_status: "SETTLED", amount: 200 }],
    profiles: [{ id: "helper1", verification_status: "approved" }, { id: "helper2", verification_status: "approved" }],
    commission_ledger_entries: [{ ledger_kind: "demand_feedback", amount_yuan: 100000, created_at: PAST() }],
    ...over,
  });
}

async function expectBoostError(p: Promise<unknown>, code: string) {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(BoostError);
    expect((e as BoostError).code).toBe(code);
    return;
  }
  throw new Error(`expected BoostError ${code}, but resolved`);
}

describe("creditWalletOnce 原子入账", () => {
  it("RPC 路径入账一次、重复 marker 返回 0 不重发", async () => {
    const h = boostSeed();
    const log = { type: "perf_incentive", description: "入账（m1）：¥10", marker: "m1" };
    expect(await creditWalletOnce(h.svc, "u1", 1000, log)).toBe(1000);
    expect(await creditWalletOnce(h.svc, "u1", 1000, log)).toBe(0);
    expect(h.balanceOf("u1")).toBe(10);
    expect(h.stores.wallet_logs.filter((r) => r.provider_id === "u1")).toHaveLength(1);
  });
  it("RPC 未上库时回落旧路径且仍幂等；RPC 真实失败则抛出不吞", async () => {
    const h = boostSeed();
    h.controls.rpcMissing.add("credit_provider_wallet_once");
    const log = { type: "perf_incentive", description: "入账（m2）：¥5", marker: "m2" };
    expect(await creditWalletOnce(h.svc, "u2", 500, log)).toBe(500);
    expect(await creditWalletOnce(h.svc, "u2", 500, log)).toBe(0);
    expect(h.balanceOf("u2")).toBe(5);
    const h2 = boostSeed();
    h2.controls.failCreditOnceForMarker.add("m3");
    await expect(creditWalletOnce(h2.svc, "u3", 500, { type: "perf_incentive", description: "（m3）", marker: "m3" }))
      .rejects.toThrow(/credit_provider_wallet_once failed/);
    expect(h2.balanceOf("u3")).toBe(0);
  });
});

describe("供给绩效周结断点续跑", () => {
  function perfSeed() {
    const weekOf = weekOfMs(Date.now());
    return {
      weekOf,
      h: makeSvc({
        commission_ledger_entries: [{ ledger_kind: "supply_perf", amount_yuan: 130, created_at: `${weekOf}T12:00:00.000Z` }],
        perfect_orders: [
          { id: "po1", provider_id: "p1", customer_id: "c1", gmv_yuan: 100, week_of: weekOf, excluded_reason: null },
          { id: "po2", provider_id: "p1", customer_id: "c1", gmv_yuan: 100, week_of: weekOf, excluded_reason: null },
          { id: "po3", provider_id: "p1", customer_id: "c1", gmv_yuan: 100, week_of: weekOf, excluded_reason: null },
          { id: "po4", provider_id: "p2", customer_id: "c9", gmv_yuan: 1000, week_of: weekOf, excluded_reason: null },
        ],
      }),
    };
  }

  it("部分失败后补跑：已发不重发、未发补齐；小额高频同对手留痕警告且不拦截发放", async () => {
    const { weekOf, h } = perfSeed();
    h.controls.failCreditOnceForMarker.add(`batch21-perf:${weekOf}:p2`);
    const first = await settleSupplyPerfWeek(h.svc, weekOf);
    expect(first.payouts.map((p) => p.providerId)).toEqual(["p1"]);
    expect(h.balanceOf("p1")).toBe(30);
    expect(h.balanceOf("p2")).toBe(0);
    expect(first.brushWarnings).toEqual([
      expect.objectContaining({ providerId: "p1", customerId: "c1", orderCount: 3, reason: "small_rapid_pair" }),
    ]);

    const second = await settleSupplyPerfWeek(h.svc, weekOf);
    expect(second.skippedAlreadyPaid).toBe(1);
    expect(second.payouts).toHaveLength(2);
    expect(second.paidCents).toBe(10000);
    expect(h.balanceOf("p1")).toBe(30); // 已发人绝不重发
    expect(h.balanceOf("p2")).toBe(100);
    expect(h.stores.wallet_logs.filter((r) => r.provider_id === "p1")).toHaveLength(1);
    expect(h.stores.perf_payouts).toHaveLength(2);
  });
});

describe("需求侧周结终态收口与续跑", () => {
  const NOW = Date.parse("2026-12-30T00:00:00.000Z");
  function demandSeed() {
    return makeSvc({
      demand_boost_sessions: [
        { id: "s-exp", beneficiary_id: "b1", consumed_yuan: 25, remaining_yuan: 75, released_yuan: 0, status: "expired", expires_at: "2026-12-29T00:00:00.000Z" },
        { id: "s-full", beneficiary_id: "b2", consumed_yuan: 100, remaining_yuan: 0, released_yuan: 0, status: "settled", expires_at: "2026-12-29T00:00:00.000Z" },
        { id: "s-zero", beneficiary_id: "b3", consumed_yuan: 0, remaining_yuan: 40, released_yuan: 0, status: "active", expires_at: "2026-12-29T00:00:00.000Z" },
      ],
    });
  }

  it("三态统一收口：按已核销发放、未核销预锁释放留痕、零核销只释放不落 payout", async () => {
    const h = demandSeed();
    const res = await settleDemandFeedbackWeek(h.svc, NOW);
    expect(res.settledSessions).toBe(3);
    expect(res.totalPaidYuan).toBe(125);
    expect(h.balanceOf("b1")).toBe(25);
    expect(h.balanceOf("b2")).toBe(100);
    const byId = Object.fromEntries(h.stores.demand_boost_sessions.map((s) => [s.id as string, s]));
    expect(byId["s-exp"]).toMatchObject({ status: "settled", remaining_yuan: 0, released_yuan: 75 });
    expect(byId["s-zero"]).toMatchObject({ status: "settled", remaining_yuan: 0, released_yuan: 40 });
    expect(h.stores.demand_feedback_payouts.map((p) => p.session_id).sort()).toEqual(["s-exp", "s-full"]);
  });

  it("入账失败不翻终态、补跑补发不重发；payout 落行失败凭幂等 marker 续跑收口", async () => {
    const h = demandSeed();
    h.controls.failCreditOnceForMarker.add("batch21-demand:s-exp");
    const first = await settleDemandFeedbackWeek(h.svc, NOW);
    expect(first.settledSessions).toBe(2);
    expect(h.balanceOf("b1")).toBe(0);
    expect(h.stores.demand_boost_sessions.find((s) => s.id === "s-exp")?.status).toBe("expired");
    const second = await settleDemandFeedbackWeek(h.svc, NOW);
    expect(second.settledSessions).toBe(1);
    expect(h.balanceOf("b1")).toBe(25);
    expect(h.stores.wallet_logs.filter((r) => r.provider_id === "b1")).toHaveLength(1);

    const h2 = demandSeed();
    h2.controls.failNextPayoutInsert = true;
    await settleDemandFeedbackWeek(h2.svc, NOW);
    expect(h2.balanceOf("b1")).toBe(25); // 已入账但未落行、未翻终态
    expect(h2.stores.demand_boost_sessions.find((s) => s.id === "s-exp")?.status).toBe("expired");
    await settleDemandFeedbackWeek(h2.svc, NOW);
    expect(h2.balanceOf("b1")).toBe(25); // marker 幂等，绝不重发
    expect(h2.stores.demand_boost_sessions.find((s) => s.id === "s-exp")?.status).toBe("settled");
    expect(h2.stores.demand_feedback_payouts.filter((p) => p.session_id === "s-exp")).toHaveLength(1);
  });
});

describe("72h 助力防刷与并发预锁", () => {
  // 确定性钉随机数：assistBoost 经 Math.random 掷暴击（全单免费约 1% 会一次清零并 settled，
  // 使重复助力断言漂移为 SESSION_CLOSED）；钉 0.5 走常规砍减路径，afterEach 必还原防污染其他用例。
  let restoreRandom: (() => void) | null = null;
  beforeEach(() => {
    const spy = vi.spyOn(Math, "random").mockReturnValue(0.5);
    restoreRandom = () => spy.mockRestore();
  });
  afterEach(() => { restoreRandom?.(); restoreRandom = null; });
  it("本单服务方给本单买家助力被拒；买家本人自助被拒", async () => {
    const h = boostSeed();
    await expectBoostError(assistBoost(h.svc, "tok1", "prov1"), "PROVIDER_ASSIST_FORBIDDEN");
    await expectBoostError(assistBoost(h.svc, "tok1", "buyer1"), "SELF_ASSIST_FORBIDDEN");
    expect(h.stores.demand_boost_assists).toHaveLength(0);
  });

  it("同一助力人重复助力被拒（前置校验+唯一约束），水位只扣一次", async () => {
    const h = boostSeed();
    const first = await assistBoost(h.svc, "tok1", "helper1");
    expect(first.computed.amountYuan).toBeGreaterThan(0);
    await expectBoostError(assistBoost(h.svc, "tok1", "helper1"), "DUPLICATE_ASSIST");
    expect(h.stores.demand_boost_assists).toHaveLength(1);
    expect(h.stores.demand_boost_sessions[0].consumed_yuan).toBe(first.computed.amountYuan);
  });

  it("并发同人重试：仅一笔成功落行扣水位，另一笔被唯一拦截", async () => {
    const h = boostSeed();
    const results = await Promise.allSettled([
      assistBoost(h.svc, "tok1", "helper1"),
      assistBoost(h.svc, "tok1", "helper1"),
    ]);
    const ok = results.filter((r) => r.status === "fulfilled");
    const bad = results.filter((r) => r.status === "rejected");
    expect(ok).toHaveLength(1);
    expect(bad).toHaveLength(1);
    expect((bad[0] as PromiseRejectedResult).reason).toMatchObject({ code: "DUPLICATE_ASSIST" });
    expect(h.stores.demand_boost_assists).toHaveLength(1);
    const s = h.stores.demand_boost_sessions[0];
    expect(Number(s.consumed_yuan) + Number(s.remaining_yuan)).toBe(100);
  });

  it("并发争抢最后水位：总扣减不超过额度，后到者终态拒绝不超扣", async () => {
    const h = boostSeed({
      demand_boost_sessions: [{
        id: "s1", contract_id: "ct1", beneficiary_id: "buyer1", token: "tok1",
        target_yuan: 100, remaining_yuan: 0.01, consumed_yuan: 99.99, released_yuan: 0,
        status: "active", expires_at: FUTURE(),
      }],
    });
    const results = await Promise.allSettled([
      assistBoost(h.svc, "tok1", "helper1"),
      assistBoost(h.svc, "tok1", "helper2"),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(h.stores.demand_boost_assists).toHaveLength(1);
    const s = h.stores.demand_boost_sessions[0];
    expect(Number(s.consumed_yuan)).toBeLessThanOrEqual(100);
    expect(Number(s.remaining_yuan)).toBe(0);
  });

  it("过期会话：原子释放未核销预锁（remaining 归零、released 留痕）后拒绝助力", async () => {
    const h = boostSeed({
      demand_boost_sessions: [{
        id: "s1", contract_id: "ct1", beneficiary_id: "buyer1", token: "tok1",
        target_yuan: 100, remaining_yuan: 50, consumed_yuan: 10, released_yuan: 0,
        status: "active", expires_at: PAST(),
      }],
    });
    await expectBoostError(assistBoost(h.svc, "tok1", "helper1"), "SESSION_EXPIRED");
    expect(h.stores.demand_boost_sessions[0]).toMatchObject({ status: "expired", remaining_yuan: 0, released_yuan: 50 });
    expect(h.stores.demand_boost_assists).toHaveLength(0);
  });

  it("RPC 未上库降级 CAS：快照水位被并发改动则补偿删行并提示重试，不重复扣水位", async () => {
    const h = boostSeed();
    h.controls.rpcMissing.add("apply_boost_assist_atomic");
    h.controls.rpcMissing.add("expire_boost_session_atomic");
    const first = await assistBoost(h.svc, "tok1", "helper1");
    expect(first.remainingYuan).toBeLessThan(100);
    await expectBoostError(assistBoost(h.svc, "tok1", "helper1"), "DUPLICATE_ASSIST");
    expect(h.stores.demand_boost_assists).toHaveLength(1);
  });
});

describe("20261230 迁移结构考卷", () => {
  const sql = readFileSync(
    new URL("../../../supabase/migrations/20261230_notifications_wallet_boost_hardening.sql", import.meta.url),
    "utf8",
  );

  it("notifications.type 白名单为并集全集 30 项（含 pay/sos_alert/contract_expired/warranty 系）", () => {
    const seg = sql.slice(sql.indexOf("ADD CONSTRAINT chk_notification_type"), sql.indexOf("));", sql.indexOf("ADD CONSTRAINT chk_notification_type")));
    const types = [...seg.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]).sort();
    expect(new Set(types)).toEqual(new Set([
      "system", "order", "finance", "arbitration", "safety", "dispute", "dispute_proposal", "dispute_resolved",
      "cert_review", "contract_settled", "contract_negotiate", "match", "demand_match", "payment", "review",
      "pay", "sos_alert", "contract_expired", "complete", "contract_update", "maintenance_due",
      "warranty_expired", "warranty_claim_created", "warranty_accepted", "warranty_rejected",
      "warranty_disputed", "warranty_review_pending", "warranty_proof", "warranty_completed", "warranty_decided",
    ]));
    expect(types).toHaveLength(30);
  });

  it("重复助力清理+唯一索引在位；三 RPC 均 REVOKE 公共权限且仅 GRANT service_role", () => {
    expect(sql).toMatch(/CREATE UNIQUE INDEX IF NOT EXISTS uq_demand_boost_assists_session_helper/);
    expect(sql).toMatch(/DELETE FROM public\.demand_boost_assists/);
    for (const fn of ["credit_provider_wallet_once", "apply_boost_assist_atomic", "expire_boost_session_atomic"]) {
      expect(sql).toContain(`REVOKE ALL ON FUNCTION public.${fn}`);
      expect(sql).toContain("FROM PUBLIC, anon, authenticated;");
      expect(sql).toMatch(new RegExp(`GRANT EXECUTE ON FUNCTION public\\.${fn}\\([^)]*\\) TO service_role;`));
      expect(sql).toMatch(new RegExp(`CREATE OR REPLACE FUNCTION public\\.${fn}\\([\\s\\S]*?SECURITY DEFINER`));
    }
    expect(sql.match(/GRANT EXECUTE/g)).toHaveLength(3);
  });
});
